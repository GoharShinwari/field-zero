import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { AudioEngine } from './audio';
import { ElementalPoseInput } from './character';
import { SizeSettings } from './config';
import { acquireEntityTarget, getEntityMass, isEntityAnchored, TargetAcquisitionResult } from './forces';
import { EntityRef } from './lineage';
import {
  cloneAssemblyPositions,
  detachPristineGeometriesForScaling,
  VisualAssembly,
} from './meshSlicer';
import { PhysicalCarrySystem } from './physicalCarry';
import { ColliderScaleSpec, EntityScaleState, PhysicsRegistry, SliceableEntity } from './physics';
import { PlayerController } from './player';
import { SizeEffects } from './sizeEffects';
import { getTerrainHeight } from './terrain';

export type SizeTargetMode = 'object' | 'self';

export interface SizeHudSnapshot {
  targetMode: SizeTargetMode;
  playerScale: number;
  targetLabel: string;
  targetScale: number | null;
  targetMass: number | null;
  baseMass: number | null;
  minScale: number;
  maxScale: number;
  massPolicy: 'density' | 'fixed';
  carryScalePolicy: 'scaled' | 'fixed';
  range: number;
  scaleRangeLabel: string;
  activeOp: 'idle' | 'grow' | 'shrink' | 'blocked';
  blockedReason: string;
  reticleLabel: string;
  reticleTone: '' | 'ready' | 'warn' | 'blocked' | 'grow' | 'shrink';
  reticleSub: string;
  feedback?: { message: string; untilMs: number };
}

interface MeshScaleEntry {
  mesh: THREE.Mesh;
  basePositions: Float32Array;
}

const COMMIT_INTERVAL = 1 / 20; // 20 Hz collider/shape rebuilds while holding LMB/RMB
const STEP_FACTOR = 1.12;
const PULSE_INTERVAL = 0.22;
const AUDIO_HOLD_INTERVAL = 0.18;
const BLOCKED_COOLDOWN = 0.45;
const IDENTITY_QUAT = { x: 0, y: 0, z: 0, w: 1 };

function formatCompactMass(kg: number): string {
  if (!Number.isFinite(kg)) return '∞';
  if (kg >= 1000) return `${(kg / 1000).toFixed(2)} t`;
  if (kg >= 100) return `${Math.round(kg)} kg`;
  return `${kg.toFixed(1)} kg`;
}

function computeWorldMinYOffset(assembly: VisualAssembly, quat: THREE.Quaternion, scale: number): number {
  const min = assembly.min;
  const max = assembly.max;
  let minY = Infinity;
  const v = new THREE.Vector3();
  for (let ix = 0; ix < 2; ix++) {
    const x = ix === 0 ? min.x : max.x;
    for (let iy = 0; iy < 2; iy++) {
      const y = iy === 0 ? min.y : max.y;
      for (let iz = 0; iz < 2; iz++) {
        const z = iz === 0 ? min.z : max.z;
        v.set(x, y, z).applyQuaternion(quat);
        if (v.y < minY) minY = v.y;
      }
    }
  }
  return (Number.isFinite(minY) ? minY : -0.25) * scale;
}

function buildScaledRapierShape(
  spec: ColliderScaleSpec,
  scale: number,
  shrinkMargin: number,
  fallbackHalfExtents: THREE.Vector3
): RAPIER.Shape {
  const s = Math.max(0.05, scale);
  const eps = Math.max(0, shrinkMargin);

  switch (spec.shapeType) {
    case RAPIER.ShapeType.Ball: {
      const r = Math.max(0.025, (spec.radius ?? 0.3) * s - eps);
      return new RAPIER.Ball(r);
    }
    case RAPIER.ShapeType.Cuboid: {
      const he = spec.halfExtents ?? fallbackHalfExtents;
      return new RAPIER.Cuboid(
        Math.max(0.025, he.x * s - eps),
        Math.max(0.025, he.y * s - eps),
        Math.max(0.025, he.z * s - eps)
      );
    }
    case RAPIER.ShapeType.RoundCuboid: {
      const he = spec.halfExtents ?? fallbackHalfExtents;
      const br = Math.max(0.004, (spec.borderRadius ?? 0.02) * s);
      return new RAPIER.RoundCuboid(
        Math.max(0.025, he.x * s - eps),
        Math.max(0.025, he.y * s - eps),
        Math.max(0.025, he.z * s - eps),
        br
      );
    }
    case RAPIER.ShapeType.Capsule: {
      const hh = Math.max(0.015, (spec.halfHeight ?? 0.25) * s - eps * 0.5);
      const r = Math.max(0.025, (spec.radius ?? 0.2) * s - eps);
      return new RAPIER.Capsule(hh, r);
    }
    case RAPIER.ShapeType.Cylinder: {
      const hh = Math.max(0.02, (spec.halfHeight ?? 0.25) * s - eps);
      const r = Math.max(0.025, (spec.radius ?? 0.25) * s - eps);
      return new RAPIER.Cylinder(hh, r);
    }
    case RAPIER.ShapeType.RoundCylinder: {
      const hh = Math.max(0.02, (spec.halfHeight ?? 0.25) * s - eps);
      const r = Math.max(0.025, (spec.radius ?? 0.25) * s - eps);
      const br = Math.max(0.004, (spec.borderRadius ?? 0.015) * s);
      return new RAPIER.RoundCylinder(hh, r, br);
    }
    case RAPIER.ShapeType.Cone: {
      const hh = Math.max(0.02, (spec.halfHeight ?? 0.25) * s - eps);
      const r = Math.max(0.025, (spec.radius ?? 0.25) * s - eps);
      return new RAPIER.Cone(hh, r);
    }
    case RAPIER.ShapeType.RoundCone: {
      const hh = Math.max(0.02, (spec.halfHeight ?? 0.25) * s - eps);
      const r = Math.max(0.025, (spec.radius ?? 0.25) * s - eps);
      const br = Math.max(0.004, (spec.borderRadius ?? 0.015) * s);
      return new RAPIER.RoundCone(hh, r, br);
    }
    case RAPIER.ShapeType.ConvexPolyhedron:
    case RAPIER.ShapeType.RoundConvexPolyhedron: {
      if (spec.vertices && spec.vertices.length >= 12) {
        const len = spec.vertices.length;
        const scaled = new Float32Array(len);
        // Estimate average vertex radius when pulling vertices inward for skin clearance probe
        let cx = 0;
        let cy = 0;
        let cz = 0;
        const count = len / 3;
        if (eps > 0 && count > 0) {
          for (let i = 0; i < len; i += 3) {
            cx += spec.vertices[i];
            cy += spec.vertices[i + 1];
            cz += spec.vertices[i + 2];
          }
          cx = (cx / count) * s;
          cy = (cy / count) * s;
          cz = (cz / count) * s;
        }
        const insetFrac = eps > 0 ? Math.min(0.14, eps / Math.max(0.12, fallbackHalfExtents.length() * s * 0.45)) : 0;
        for (let i = 0; i < len; i += 3) {
          const vx = spec.vertices[i] * s;
          const vy = spec.vertices[i + 1] * s;
          const vz = spec.vertices[i + 2] * s;
          if (insetFrac > 0) {
            scaled[i] = vx + (cx - vx) * insetFrac;
            scaled[i + 1] = vy + (cy - vy) * insetFrac;
            scaled[i + 2] = vz + (cz - vz) * insetFrac;
          } else {
            scaled[i] = vx;
            scaled[i + 1] = vy;
            scaled[i + 2] = vz;
          }
        }
        try {
          if (spec.shapeType === RAPIER.ShapeType.RoundConvexPolyhedron) {
            const br = Math.max(0.003, (spec.borderRadius ?? 0.012) * s);
            return new RAPIER.RoundConvexPolyhedron(scaled, undefined, br);
          }
          return new RAPIER.ConvexPolyhedron(scaled);
        } catch {
          // Fall back safely to conservative cuboid at extreme tiny scales
        }
      }
      return new RAPIER.Cuboid(
        Math.max(0.025, fallbackHalfExtents.x * s - eps),
        Math.max(0.025, fallbackHalfExtents.y * s - eps),
        Math.max(0.025, fallbackHalfExtents.z * s - eps)
      );
    }
    default: {
      return new RAPIER.Cuboid(
        Math.max(0.025, fallbackHalfExtents.x * s - eps),
        Math.max(0.025, fallbackHalfExtents.y * s - eps),
        Math.max(0.025, fallbackHalfExtents.z * s - eps)
      );
    }
  }
}

export class SizeController {
  public power?: import('./combatRules').PowerGate;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly physics: PhysicsRegistry;
  private readonly player: PlayerController;
  private readonly carry: PhysicalCarrySystem;
  private readonly effects: SizeEffects;
  private readonly audio: AudioEngine;
  private settings: SizeSettings;

  private active = false;
  private reducedEffects = false;
  private targetMode: SizeTargetMode = 'object';

  private lmbDown = false;
  private rmbDown = false;
  private commitTimer = 0;
  private pulseCooldown = 0;
  private audioHoldCooldown = 0;
  private blockedNoticeCooldown = 0;

  private hover: TargetAcquisitionResult | null = null;
  private lockedRef: EntityRef | null = null;
  private blockedReason = '';
  private blockedTimer = 0;
  private blockedObjPreview: {
    id: number;
    generation: number;
    assembly: VisualAssembly;
    pos: THREE.Vector3;
    quat: THREE.Quaternion;
    ratio: number;
  } | null = null;
  private blockedSelfPreview: {
    center: THREE.Vector3;
    scale: number;
  } | null = null;

  private poseAction: ElementalPoseInput['action'] = 'idle';
  private poseAge = 1;
  private feedback: { message: string; untilMs: number } | undefined;

  private readonly meshEntriesByState = new WeakMap<EntityScaleState, MeshScaleEntry[]>();
  private readonly writableAssemblies = new WeakSet<VisualAssembly>();
  private readonly camOrigin = new THREE.Vector3();
  private readonly camDir = new THREE.Vector3();
  private readonly eyePos = new THREE.Vector3();

  constructor(
    camera: THREE.PerspectiveCamera,
    physics: PhysicsRegistry,
    player: PlayerController,
    carry: PhysicalCarrySystem,
    effects: SizeEffects,
    audio: AudioEngine,
    settings: SizeSettings
  ) {
    this.camera = camera;
    this.physics = physics;
    this.player = player;
    this.carry = carry;
    this.effects = effects;
    this.audio = audio;
    this.settings = { ...settings };
  }

  public configure(next: SizeSettings): void {
    const massPolicyChanged = this.settings.massPolicy !== next.massPolicy;
    const carryPolicyChanged = this.settings.carryScalePolicy !== next.carryScalePolicy;
    this.settings = { ...next };
    if (massPolicyChanged) {
      this.syncExistingEntityMassPolicy();
    }
    if (carryPolicyChanged || this.active) {
      this.updateCarryContext();
    }
  }

  public setActive(active: boolean): void {
    this.active = active;
    if (!active) {
      this.suspend();
      this.effects.clear();
    } else {
      this.updateCarryContext();
    }
  }

  public suspend(): void {
    this.lmbDown = false;
    this.rmbDown = false;
    this.lockedRef = null;
    this.commitTimer = 0;
    this.blockedObjPreview = null;
    this.blockedSelfPreview = null;
    this.effects.syncPreviews({ hoverEntity: null, blockedObject: null, blockedSelf: null });
  }

  public reset(restorePlayerScale = false): void {
    this.suspend();
    this.hover = null;
    this.blockedReason = '';
    this.blockedTimer = 0;
    this.poseAction = 'idle';
    this.poseAge = 1;
    this.feedback = undefined;
    this.effects.clear();
    if (restorePlayerScale && Math.abs(this.player.scale - 1.0) > 1e-4) {
      this.player.setScale(1.0, 'center');
    }
    this.updateCarryContext();
  }

  public tryRestorePlayerScaleOnExit(): boolean {
    if (Math.abs(this.player.scale - 1.0) <= 1e-4) return true;
    const anchor: 'feet' | 'center' = this.isPlayerGroundedForScale() ? 'feet' : 'center';
    const evalRes = this.evaluateSelfScaleCandidate(this.player.scale, 1.0, anchor);
    if (!evalRes.ok) return false;
    this.player.setScale(1.0, anchor);
    this.carry.setPlayerScaleContext(1, this.settings.carryScalePolicy === 'scaled');
    return true;
  }

  public handleEntityRemoved(entityId: number): void {
    if (this.lockedRef?.id === entityId) {
      this.lockedRef = null;
    }
    if (this.hover?.entity?.id === entityId) {
      this.hover = null;
    }
    if (this.blockedObjPreview?.id === entityId) {
      this.blockedObjPreview = null;
      this.effects.syncPreviews({ hoverEntity: null, blockedObject: null, blockedSelf: this.blockedSelfPreview });
    }
  }

  public updateCarryContext(): void {
    const pScale = this.player.scale;
    this.carry.setPlayerScaleContext(pScale, this.settings.carryScalePolicy === 'scaled');
  }

  public getElementalPose(): ElementalPoseInput {
    const activePose = this.lmbDown || this.rmbDown || this.poseAge < 0.25;
    return {
      ability: 'size',
      action: activePose ? this.poseAction : 'idle',
      age: this.poseAge,
      holdBlend: this.lmbDown || this.rmbDown ? 1 : 0,
      twoHanded: this.targetMode === 'self',
    };
  }

  public toggleTargetMode(): void {
    if (!this.active) return;
    this.lmbDown = false;
    this.rmbDown = false;
    this.lockedRef = null;
    this.blockedObjPreview = null;
    this.blockedSelfPreview = null;
    this.targetMode = this.targetMode === 'object' ? 'self' : 'object';
    this.showFeedback(
      this.targetMode === 'self'
        ? `Target: Self (${this.player.scale.toFixed(2)}×)`
        : 'Target: Object',
      750
    );
  }

  public onMouseDown(button: number): void {
    if (!this.active) return;
    if (this.carry.isHolding()) return;

    if (button === 0) {
      this.lmbDown = true;
      this.rmbDown = false;
    } else if (button === 2) {
      this.rmbDown = true;
      this.lmbDown = false;
    } else {
      return;
    }

    if (this.targetMode === 'object') {
      this.refreshHover();
      if (this.hover?.entity && this.hover.eligible && this.hover.ref) {
        this.lockedRef = { ...this.hover.ref };
      } else {
        this.lockedRef = null;
        if (this.hover?.reason === 'anchored') {
          this.notifyBlocked('That structure is secured', this.hover.hitPoint, 0.7);
        } else if (this.hover?.reason === 'range') {
          this.notifyBlocked('Target out of range', this.hover.hitPoint, 0.6);
        } else if (this.hover?.reason === 'blocked') {
          this.notifyBlocked('Line of sight blocked', this.hover.hitPoint, 0.6);
        }
      }
    }

    // Immediate first responsive commit
    this.commitTimer = 0;
    this.applyScaleStep(button === 0 ? 1 : -1, COMMIT_INTERVAL, true);
  }

  public onMouseUp(button: number, _isPlaying: boolean): void {
    if (button === 0) this.lmbDown = false;
    if (button === 2) this.rmbDown = false;
    if (!this.lmbDown && !this.rmbDown) {
      this.lockedRef = null;
    }
  }

  public stepScale(stepDir: number): void {
    if (!this.active || stepDir === 0) return;
    if (this.carry.isHolding()) {
      this.showFeedback('Drop held item before resizing', 750);
      return;
    }
    const factor = stepDir > 0 ? STEP_FACTOR : 1 / STEP_FACTOR;

    if (this.targetMode === 'self') {
      const target = THREE.MathUtils.clamp(
        this.player.scale * factor,
        this.settings.minPlayerScale,
        this.settings.maxPlayerScale
      );
      this.commitSelfScale(target, stepDir > 0 ? 'grow' : 'shrink', true);
      return;
    }

    this.refreshHover();
    const targetEnt = this.hover?.eligible ? this.hover.entity : null;
    if (!targetEnt) {
      this.showFeedback(this.describeRejectedTarget(this.hover), 750);
      return;
    }
    const cur = targetEnt.scaleState?.scale ?? 1.0;
    const next = THREE.MathUtils.clamp(
      cur * factor,
      this.settings.minObjectScale,
      this.settings.maxObjectScale
    );
    this.commitEntityScale(targetEnt, next, stepDir > 0 ? 'grow' : 'shrink', true);
  }

  public restoreTarget(): void {
    if (!this.active) return;
    if (this.carry.isHolding()) {
      this.showFeedback('Drop held item before restoring', 750);
      return;
    }

    if (this.targetMode === 'self') {
      if (Math.abs(this.player.scale - 1.0) <= 1e-3) {
        this.showFeedback('Already at 1.00×', 550);
        return;
      }
      this.commitSelfScale(1.0, 'restore', true);
      return;
    }

    this.refreshHover();
    const targetEnt = this.hover?.eligible ? this.hover.entity : null;
    if (!targetEnt) {
      this.showFeedback(this.describeRejectedTarget(this.hover), 750);
      return;
    }
    const cur = targetEnt.scaleState?.scale ?? 1.0;
    if (Math.abs(cur - 1.0) <= 1e-3) {
      this.showFeedback('Object already at 1.00×', 550);
      return;
    }
    this.commitEntityScale(targetEnt, 1.0, 'restore', true);
  }

  public update(dt: number, isPlaying: boolean, reducedEffects = false): void {
    this.reducedEffects = reducedEffects;
    this.effects.update(dt);
    this.pulseCooldown = Math.max(0, this.pulseCooldown - dt);
    this.audioHoldCooldown = Math.max(0, this.audioHoldCooldown - dt);
    this.blockedNoticeCooldown = Math.max(0, this.blockedNoticeCooldown - dt);
    this.poseAge += dt;

    if (this.blockedTimer > 0) {
      this.blockedTimer = Math.max(0, this.blockedTimer - dt);
      if (this.blockedTimer === 0) {
        this.blockedReason = '';
        this.blockedObjPreview = null;
        this.blockedSelfPreview = null;
      }
    }

    if (!this.active) return;

    if (!isPlaying || this.carry.isHolding()) {
      this.lmbDown = false;
      this.rmbDown = false;
      this.lockedRef = null;
      this.effects.syncPreviews({ hoverEntity: null, blockedObject: null, blockedSelf: null });
      return;
    }

    if (this.targetMode === 'object') {
      this.refreshHover();
    } else {
      this.hover = null;
    }

    const holdDir = this.lmbDown ? 1 : this.rmbDown ? -1 : 0;
    if (holdDir !== 0) {
      this.commitTimer += dt;
      if (this.commitTimer >= COMMIT_INTERVAL) {
        const stepDt = Math.min(0.12, this.commitTimer);
        this.commitTimer = 0;
        this.applyScaleStep(holdDir, stepDt, false);
      }
    } else {
      this.commitTimer = 0;
    }

    // Sync hover outline & blocked previews
    let hoverPreview: Parameters<SizeEffects['syncPreviews']>[0]['hoverEntity'] = null;
    if (this.targetMode === 'object') {
      const displayEnt = this.resolveLockedOrHoverEntity();
      if (displayEnt) {
        hoverPreview = {
          id: displayEnt.id,
          generation: displayEnt.generation,
          scale: displayEnt.scaleState?.scale ?? 1.0,
          assembly: displayEnt.assembly,
          pos: displayEnt.currPos,
          quat: displayEnt.currQuat,
          tone:
            this.blockedTimer > 0
              ? 'blocked'
              : holdDir > 0
                ? 'grow'
                : holdDir < 0
                  ? 'shrink'
                  : 'ready',
        };
      }
    }

    this.effects.syncPreviews({
      hoverEntity: hoverPreview,
      blockedObject: this.blockedObjPreview,
      blockedSelf: this.blockedSelfPreview,
    });

    if (this.poseAge < 0.25) {
      this.player.setElementalPose(this.getElementalPose());
    }
  }

  public getFeedback(): { message: string; untilMs: number } | undefined {
    return this.feedback && this.feedback.untilMs > performance.now() ? this.feedback : undefined;
  }

  public getHudSnapshot(): SizeHudSnapshot {
    const pScale = this.player.scale;
    const displayEnt = this.targetMode === 'object' ? this.resolveLockedOrHoverEntity() : null;
    const objScale = displayEnt ? (displayEnt.scaleState?.scale ?? 1.0) : null;
    const objMass = displayEnt ? getEntityMass(displayEnt) : null;
    const baseMass = displayEnt ? (displayEnt.scaleState?.baselineMass ?? objMass) : null;

    const minS = this.targetMode === 'self' ? this.settings.minPlayerScale : this.settings.minObjectScale;
    const maxS = this.targetMode === 'self' ? this.settings.maxPlayerScale : this.settings.maxObjectScale;
    const rangeLabel = `${minS.toFixed(2)}×–${maxS.toFixed(1)}×`;

    const activeOp: SizeHudSnapshot['activeOp'] =
      this.blockedTimer > 0
        ? 'blocked'
        : this.lmbDown
          ? 'grow'
          : this.rmbDown
            ? 'shrink'
            : 'idle';

    let reticleLabel = '';
    let reticleTone: SizeHudSnapshot['reticleTone'] = '';
    let reticleSub = '';

    if (this.carry.isHolding()) {
      reticleLabel = '';
      reticleSub = '';
    } else if (this.targetMode === 'self') {
      if (this.blockedTimer > 0 || activeOp !== 'idle' || Math.abs(pScale - 1.0) > 0.01) {
        reticleLabel = `Self · ${pScale.toFixed(2)}×`;
        reticleTone =
          activeOp === 'blocked'
            ? 'blocked'
            : activeOp === 'grow'
              ? 'grow'
              : activeOp === 'shrink'
                ? 'shrink'
                : 'ready';
        if (this.blockedTimer > 0 && this.blockedReason) {
          reticleSub = this.blockedReason;
        }
      }
    } else if (displayEnt) {
      const label = displayEnt.label ?? 'Object';
      reticleLabel = `${label} · ${(objScale ?? 1).toFixed(2)}× · ${formatCompactMass(objMass ?? 0)}`;
      reticleTone =
        activeOp === 'blocked'
          ? 'blocked'
          : activeOp === 'grow'
            ? 'grow'
            : activeOp === 'shrink'
              ? 'shrink'
              : 'ready';
      if (this.blockedTimer > 0 && this.blockedReason) {
        reticleSub = this.blockedReason;
      }
    } else if (this.hover?.reason === 'anchored') {
      reticleLabel = 'Anchored Structure';
      reticleTone = 'warn';
      reticleSub = 'Fixed / supported geometry · Press Q for Self';
    } else if (this.hover?.reason === 'range') {
      reticleLabel = 'Out of Range';
      reticleTone = 'warn';
      reticleSub = `Move within ${this.settings.range.toFixed(0)} m`;
    } else if (this.hover?.reason === 'blocked') {
      reticleLabel = 'Line of Sight Blocked';
      reticleTone = 'warn';
    }

    return {
      targetMode: this.targetMode,
      playerScale: pScale,
      targetLabel:
        this.targetMode === 'self'
          ? 'Self'
          : displayEnt
            ? displayEnt.label ?? 'Object'
            : this.hover?.reason === 'anchored'
              ? 'Anchored'
              : 'None',
      targetScale: this.targetMode === 'self' ? pScale : objScale,
      targetMass: this.targetMode === 'self' ? null : objMass,
      baseMass: this.targetMode === 'self' ? null : baseMass,
      minScale: minS,
      maxScale: maxS,
      massPolicy: this.settings.massPolicy,
      carryScalePolicy: this.settings.carryScalePolicy,
      range: this.settings.range,
      scaleRangeLabel: rangeLabel,
      activeOp,
      blockedReason: this.blockedTimer > 0 ? this.blockedReason : '',
      reticleLabel,
      reticleTone,
      reticleSub,
      feedback: this.getFeedback(),
    };
  }

  private resolveLockedOrHoverEntity(): SliceableEntity | null {
    if (this.lockedRef) {
      const resolved = this.physics.resolveEntityRef(this.lockedRef);
      if (
        resolved &&
        !resolved.isFixed &&
        !isEntityAnchored(this.physics, resolved) &&
        resolved.id !== this.physics.getHeldEntityId()
      ) {
        const dist = this.player.getEyePosition().distanceTo(resolved.currPos);
        if (dist <= this.settings.range * 1.2) {
          return resolved;
        }
      }
      this.lockedRef = null;
    }
    return this.hover?.eligible ? this.hover.entity : null;
  }

  private refreshHover(): void {
    this.camera.getWorldPosition(this.camOrigin);
    this.camera.getWorldDirection(this.camDir);
    this.eyePos.copy(this.player.getEyePosition());

    this.hover = acquireEntityTarget(this.physics, {
      camOrigin: this.camOrigin,
      camDir: this.camDir,
      eyePos: this.eyePos,
      playerCollider: this.physics.world.getCollider(this.player.getColliderHandle()) ?? undefined,
      playerBody: this.player.getBody(),
      maxRange: this.settings.range,
      assistDeg: 2.2,
      requireDynamic: true,
      checkLos: true,
    });
  }

  private applyScaleStep(dir: 1 | -1, stepDt: number, immediate: boolean): void {
    const mult = Math.pow(2, dir * this.settings.scaleRate * stepDt);

    if (this.targetMode === 'self') {
      const cur = this.player.scale;
      const target = THREE.MathUtils.clamp(
        cur * mult,
        this.settings.minPlayerScale,
        this.settings.maxPlayerScale
      );
      if (Math.abs(target - cur) < 1e-4) {
        if (immediate) {
          this.showFeedback(dir > 0 ? 'At maximum player size' : 'At minimum player size', 600);
        }
        return;
      }
      if (!this.power || this.power(1 + Math.abs(target - cur), immediate ? undefined : stepDt) !== undefined) {
        this.commitSelfScale(target, dir > 0 ? 'grow' : 'shrink', immediate);
      }
      return;
    }

    const ent = this.resolveLockedOrHoverEntity();
    if (!ent) {
      const actorHit = this.physics.actors?.raycast(this.camOrigin, this.camDir, this.settings.range);
      if (!actorHit) return;
      const next = THREE.MathUtils.clamp(
        actorHit.scale * mult,
        this.settings.minObjectScale,
        this.settings.maxObjectScale
      );
      if (this.power && this.power(1, immediate ? undefined : stepDt) === undefined) return;
      if (this.physics.actors?.setScale(actorHit, next)) {
      } else this.showFeedback('Not enough room to resize that person', 650);
      return;
    }
    const cur = ent.scaleState?.scale ?? 1.0;
    const target = THREE.MathUtils.clamp(
      cur * mult,
      this.settings.minObjectScale,
      this.settings.maxObjectScale
    );
    if (Math.abs(target - cur) < 1e-4) {
      if (immediate) {
        this.showFeedback(dir > 0 ? 'At maximum object size' : 'At minimum object size', 600);
      }
      return;
    }
    if (!this.power || this.power(1 + Math.abs(target - cur), immediate ? undefined : stepDt) !== undefined) {
      this.commitEntityScale(ent, target, dir > 0 ? 'grow' : 'shrink', immediate);
    }
  }

  private ensureEntityScaleState(ent: SliceableEntity): {
    state: EntityScaleState;
    meshEntries: MeshScaleEntry[];
  } {
    if (!ent.scaleState) {
      const baselineAssembly = cloneAssemblyPositions(ent.assembly);
      const meshEntries = detachPristineGeometriesForScaling(ent.mesh);

      const bt = ent.body.translation();
      const br = ent.body.rotation();
      const bodyPos = new THREE.Vector3(bt.x, bt.y, bt.z);
      const invBodyQuat = new THREE.Quaternion(br.x, br.y, br.z, br.w).invert();

      const baselineDescs: ColliderScaleSpec[] = ent.colliders.map((col) => {
        const ct = col.translation();
        const cr = col.rotation();
        const localOffset = new THREE.Vector3(ct.x, ct.y, ct.z).sub(bodyPos).applyQuaternion(invBodyQuat);
        const localQuat = invBodyQuat.clone().multiply(new THREE.Quaternion(cr.x, cr.y, cr.z, cr.w));
        const sh = col.shape;
        const spec: ColliderScaleSpec = {
          shapeType: sh.type,
          localOffset,
          localQuat,
          density: col.density(),
          baseMass: col.mass(),
        };

        switch (sh.type) {
          case RAPIER.ShapeType.Ball:
            spec.radius = (sh as RAPIER.Ball).radius;
            break;
          case RAPIER.ShapeType.Cuboid: {
            const he = (sh as RAPIER.Cuboid).halfExtents;
            spec.halfExtents = new THREE.Vector3(he.x, he.y, he.z);
            break;
          }
          case RAPIER.ShapeType.RoundCuboid: {
            const rc = sh as RAPIER.RoundCuboid;
            spec.halfExtents = new THREE.Vector3(rc.halfExtents.x, rc.halfExtents.y, rc.halfExtents.z);
            spec.borderRadius = rc.borderRadius;
            break;
          }
          case RAPIER.ShapeType.Capsule: {
            const cap = sh as RAPIER.Capsule;
            spec.halfHeight = cap.halfHeight;
            spec.radius = cap.radius;
            break;
          }
          case RAPIER.ShapeType.Cylinder: {
            const cyl = sh as RAPIER.Cylinder;
            spec.halfHeight = cyl.halfHeight;
            spec.radius = cyl.radius;
            break;
          }
          case RAPIER.ShapeType.RoundCylinder: {
            const rcyl = sh as RAPIER.RoundCylinder;
            spec.halfHeight = rcyl.halfHeight;
            spec.radius = rcyl.radius;
            spec.borderRadius = rcyl.borderRadius;
            break;
          }
          case RAPIER.ShapeType.Cone: {
            const cone = sh as RAPIER.Cone;
            spec.halfHeight = cone.halfHeight;
            spec.radius = cone.radius;
            break;
          }
          case RAPIER.ShapeType.RoundCone: {
            const rcone = sh as RAPIER.RoundCone;
            spec.halfHeight = rcone.halfHeight;
            spec.radius = rcone.radius;
            spec.borderRadius = rcone.borderRadius;
            break;
          }
          case RAPIER.ShapeType.ConvexPolyhedron:
          case RAPIER.ShapeType.RoundConvexPolyhedron: {
            const poly = sh as RAPIER.ConvexPolyhedron;
            spec.vertices = new Float32Array(poly.vertices);
            if (sh.type === RAPIER.ShapeType.RoundConvexPolyhedron) {
              spec.borderRadius = (sh as RAPIER.RoundConvexPolyhedron).borderRadius;
            }
            break;
          }
          default: {
            const halfSize = baselineAssembly.max.clone().sub(baselineAssembly.min).multiplyScalar(0.5);
            spec.halfExtents = new THREE.Vector3(
              Math.max(0.05, halfSize.x),
              Math.max(0.05, halfSize.y),
              Math.max(0.05, halfSize.z)
            );
            break;
          }
        }
        return spec;
      });

      ent.scaleState = {
        scale: 1.0,
        baselineAssembly,
        baselineDescs,
        baselineMass: Math.max(0.05, ent.body.mass()),
        massPolicy: this.settings.massPolicy,
      };
      this.meshEntriesByState.set(ent.scaleState, meshEntries);
      return { state: ent.scaleState, meshEntries };
    }

    let meshEntries = this.meshEntriesByState.get(ent.scaleState);
    if (!meshEntries) {
      meshEntries = detachPristineGeometriesForScaling(ent.mesh);
      const curScale = ent.scaleState.scale;
      if (Math.abs(curScale - 1.0) > 1e-4) {
        const inv = 1 / curScale;
        for (const entry of meshEntries) {
          for (let i = 0; i < entry.basePositions.length; i++) {
            entry.basePositions[i] *= inv;
          }
        }
      }
      this.meshEntriesByState.set(ent.scaleState, meshEntries);
    }

    return { state: ent.scaleState, meshEntries };
  }

  private evaluateEntityScaleCandidate(
    ent: SliceableEntity,
    state: EntityScaleState,
    s0: number,
    s1: number,
    baseMinYOffset1x: number,
    grounded: boolean
  ): {
    ok: boolean;
    pos: THREE.Vector3;
    pushEntities: SliceableEntity[];
    reason: string;
  } {
    const pos = ent.currPos.clone();
    if (grounded) {
      pos.y += baseMinYOffset1x * (s0 - s1);
    }

    const groundY = getTerrainHeight(pos.x, pos.z);
    const bottomY = pos.y + baseMinYOffset1x * s1;
    if (bottomY < groundY - 0.02) {
      pos.y += groundY - bottomY - 0.01;
    }

    if (s1 <= s0 + 1e-5) {
      return { ok: true, pos, pushEntities: [], reason: '' };
    }

    const fallbackHE = state.baselineAssembly.max
      .clone()
      .sub(state.baselineAssembly.min)
      .multiplyScalar(0.5);
    const skin = Math.max(0.02, Math.min(0.036, 0.02 * s1));
    const liftY = grounded ? Math.max(0.01, 0.008 * s1) : 0;
    const entMass = Math.max(0.05, ent.body.mass());
    const playerColHandle = this.player.getColliderHandle();
    const playerBodyHandle = this.player.getBody().handle;
    const heldId = this.physics.getHeldEntityId();

    const pushIds = new Set<number>();
    const pushEntities: SliceableEntity[] = [];
    let blocked = false;
    let reason = 'Not enough room';

    for (const spec of state.baselineDescs) {
      const probe = buildScaledRapierShape(spec, s1, skin, fallbackHE);
      const wPos = spec.localOffset
        .clone()
        .multiplyScalar(s1)
        .applyQuaternion(ent.currQuat)
        .add(pos);
      wPos.y += liftY;
      const wRot = ent.currQuat.clone().multiply(spec.localQuat);

      this.physics.world.intersectionsWithShape(
        wPos,
        wRot,
        probe,
        (col) => {
          if (col.isSensor()) return true;
          if (col.parent()?.handle === ent.body.handle) return true;
          if (col.handle === playerColHandle || col.parent()?.handle === playerBodyHandle) {
            blocked = true;
            reason = 'Blocked by player';
            return false;
          }

          const hitEnt = this.physics.getEntityByCollider(col);
          if (
            this.settings.growthPush &&
            hitEnt &&
            !hitEnt.isFixed &&
            !isEntityAnchored(this.physics, hitEnt) &&
            hitEnt.id !== heldId &&
            getEntityMass(hitEnt) <= Math.max(65, entMass * 2.5)
          ) {
            if (!pushIds.has(hitEnt.id)) {
              pushIds.add(hitEnt.id);
              pushEntities.push(hitEnt);
            }
            return true;
          }

          blocked = true;
          reason = hitEnt?.isFixed || (hitEnt && isEntityAnchored(this.physics, hitEnt))
            ? 'Blocked by structure'
            : 'Not enough room';
          return false;
        },
        RAPIER.QueryFilterFlags.EXCLUDE_SENSORS
      );

      if (blocked) break;
    }

    return { ok: !blocked, pos, pushEntities, reason };
  }

  private commitEntityScale(
    ent: SliceableEntity,
    requestedScale: number,
    kind: 'grow' | 'shrink' | 'restore',
    immediate: boolean
  ): boolean {
    if (ent.isFixed || isEntityAnchored(this.physics, ent)) {
      this.notifyBlocked('That structure is secured', ent.currPos, 0.7);
      return false;
    }

    const { state, meshEntries } = this.ensureEntityScaleState(ent);
    const s0 = state.scale;
    const minObj = Math.min(this.settings.minObjectScale, s0, 1);
    const maxObj = Math.max(this.settings.maxObjectScale, s0, 1);
    const target = THREE.MathUtils.clamp(requestedScale, minObj, maxObj);
    if (Math.abs(target - s0) < 1e-4) return false;

    const u0 = computeWorldMinYOffset(state.baselineAssembly, ent.currQuat, 1.0);
    const bottomWorldY = ent.currPos.y + u0 * s0;
    const lv = ent.body.linvel();
    let grounded = false;
    if (Math.abs(lv.y) < 1.2) {
      const terrainH = getTerrainHeight(ent.currPos.x, ent.currPos.z);
      if (bottomWorldY <= terrainH + 0.16) {
        grounded = true;
      } else {
        const downRay = new RAPIER.Ray(
          { x: ent.currPos.x, y: bottomWorldY + 0.12, z: ent.currPos.z },
          { x: 0, y: -1, z: 0 }
        );
        const supHit = this.physics.world.castRay(
          downRay,
          0.26,
          true,
          RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
          undefined,
          undefined,
          ent.body
        );
        grounded = supHit !== null;
      }
    }

    let nextScale = target;
    let evalResult = this.evaluateEntityScaleCandidate(ent, state, s0, nextScale, u0, grounded);
    let wasBlocked = false;

    if (!evalResult.ok && target > s0) {
      let lo = s0;
      let hi = target;
      let bestEval = evalResult;
      let bestS = s0;

      for (let i = 0; i < 8; i++) {
        const mid = (lo + hi) * 0.5;
        const probe = this.evaluateEntityScaleCandidate(ent, state, s0, mid, u0, grounded);
        if (probe.ok) {
          lo = mid;
          bestS = mid;
          bestEval = probe;
        } else {
          hi = mid;
        }
      }

      if (bestS - s0 < 0.012) {
        this.blockedObjPreview = {
          id: ent.id,
          generation: ent.generation,
          assembly: ent.assembly,
          pos: evalResult.pos,
          quat: ent.currQuat.clone(),
          ratio: target / s0,
        };
        this.notifyBlocked(evalResult.reason, evalResult.pos, Math.max(0.5, ent.assembly.boundingRadius));
        return false;
      }

      wasBlocked = true;
      nextScale = bestS;
      evalResult = bestEval;
    }

    this.blockedObjPreview = null;

    // 1. Apply collider scale & mass policy
    const oldMass = Math.max(0.05, ent.body.mass());
    const fallbackHE = state.baselineAssembly.max
      .clone()
      .sub(state.baselineAssembly.min)
      .multiplyScalar(0.5);

    for (let i = 0; i < ent.colliders.length; i++) {
      const col = ent.colliders[i];
      const spec = state.baselineDescs[Math.min(i, state.baselineDescs.length - 1)];
      const newShape = buildScaledRapierShape(spec, nextScale, 0, fallbackHE);
      col.setShape(newShape);
      col.setTranslationWrtParent({
        x: spec.localOffset.x * nextScale,
        y: spec.localOffset.y * nextScale,
        z: spec.localOffset.z * nextScale,
      });
      if (this.settings.massPolicy === 'density') {
        col.setDensity(spec.density);
      } else {
        col.setMass(spec.baseMass);
      }
    }
    ent.body.recomputeMassPropertiesFromColliders();

    state.scale = nextScale;
    state.massPolicy = this.settings.massPolicy;

    // 2. Apply anchored pose & optional momentum conservation
    ent.body.setTranslation(evalResult.pos, true);
    ent.currPos.copy(evalResult.pos);
    ent.prevPos.copy(evalResult.pos);

    if (this.settings.momentumPolicy === 'momentum') {
      const newMass = Math.max(0.05, ent.body.mass());
      const vRatio = THREE.MathUtils.clamp(oldMass / newMass, 0.12, 3.5);
      const nextVel = new THREE.Vector3(lv.x, lv.y, lv.z).multiplyScalar(vRatio);
      nextVel.clampLength(0, 45);
      ent.body.setLinvel(nextVel, true);

      const av = ent.body.angvel();
      const wRatio = THREE.MathUtils.clamp(Math.pow(s0 / nextScale, 1.5), 0.25, 2.5);
      ent.body.setAngvel(
        { x: av.x * wRatio, y: av.y * wRatio, z: av.z * wRatio },
        true
      );
    }
    ent.body.wakeUp();

    // 3. Push overlapping light dynamic props outward if growthPush applies
    if (evalResult.pushEntities.length > 0) {
      const pushDir = new THREE.Vector3();
      for (const pEnt of evalResult.pushEntities) {
        pushDir.subVectors(pEnt.currPos, evalResult.pos);
        if (pushDir.lengthSq() < 1e-4) pushDir.set(0, 1, 0);
        pushDir.y = Math.max(0.15, pushDir.y);
        pushDir.normalize();
        const impulseMag = Math.min(24, pEnt.body.mass() * (2.6 + (nextScale - s0) * 4));
        pEnt.body.applyImpulse(
          { x: pushDir.x * impulseMag, y: pushDir.y * impulseMag, z: pushDir.z * impulseMag },
          true
        );
        pEnt.body.wakeUp();
      }
    }

    // 4. Update canonical visual geometry & assembly vertices (never mutate mesh.scale)
    if (!this.writableAssemblies.has(ent.assembly)) {
      ent.assembly = cloneAssemblyPositions(ent.assembly);
      this.writableAssemblies.add(ent.assembly);
    }
    ent.mesh.scale.set(1, 1, 1);
    for (const entry of meshEntries) {
      const posAttr = entry.mesh.geometry.getAttribute('position');
      if (posAttr && posAttr.array) {
        const arr = posAttr.array as Float32Array;
        const len = Math.min(arr.length, entry.basePositions.length);
        for (let i = 0; i < len; i++) {
          arr[i] = entry.basePositions[i] * nextScale;
        }
        posAttr.needsUpdate = true;
        entry.mesh.geometry.computeBoundingBox();
        entry.mesh.geometry.computeBoundingSphere();
      }
    }

    for (let i = 0; i < ent.assembly.components.length; i++) {
      const comp = ent.assembly.components[i];
      const baseComp = state.baselineAssembly.components[i];
      if (!baseComp) continue;
      for (let j = 0; j < comp.positions.length; j++) {
        comp.positions[j] = baseComp.positions[j] * nextScale;
      }
      comp.min.copy(baseComp.min).multiplyScalar(nextScale);
      comp.max.copy(baseComp.max).multiplyScalar(nextScale);
    }
    ent.assembly.min.copy(state.baselineAssembly.min).multiplyScalar(nextScale);
    ent.assembly.max.copy(state.baselineAssembly.max).multiplyScalar(nextScale);
    ent.assembly.boundingRadius = state.baselineAssembly.boundingRadius * nextScale;
    ent.assembly.volume = state.baselineAssembly.volume * nextScale * nextScale * nextScale;
    ent.baseMinY = evalResult.pos.y + u0 * nextScale;

    this.physics.lineage.setScale(ent.id, nextScale);
    this.physics.syncEntityInterpolation(ent);
    this.physics.refreshSceneQueries();

    // 5. Feedback, FX, and Audio
    this.poseAction = nextScale >= s0 ? 'grow' : 'shrink';
    this.poseAge = 0;

    if (immediate || this.pulseCooldown <= 0) {
      this.effects.spawnPulse(
        evalResult.pos,
        Math.max(0.45, ent.assembly.boundingRadius),
        kind,
        this.settings.effectIntensity,
        this.reducedEffects
      );
      this.pulseCooldown = PULSE_INTERVAL;
    }

    if (immediate || this.audioHoldCooldown <= 0) {
      this.audio.playSizeCue(kind, nextScale);
      this.audioHoldCooldown = AUDIO_HOLD_INTERVAL;
    }

    if (wasBlocked) {
      this.blockedReason = 'Not enough room to grow further';
      this.blockedTimer = 0.55;
    } else {
      this.blockedTimer = 0;
      this.blockedReason = '';
    }

    return true;
  }

  private isPlayerGroundedForScale(): boolean {
    const dims = this.player.getCapsuleDimensions();
    const center = this.player.getCenterPos();
    const totalHalf = dims.halfHeight + dims.radius;
    const terrainY = getTerrainHeight(center.x, center.z);
    if (center.y - totalHalf <= terrainY + 0.14) return true;

    const pCol = this.physics.world.getCollider(this.player.getColliderHandle()) ?? undefined;
    const hit = this.physics.world.castRay(
      new RAPIER.Ray(center, { x: 0, y: -1, z: 0 }),
      totalHalf + 0.16,
      true,
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
      undefined,
      pCol,
      this.player.getBody()
    );
    return hit !== null;
  }

  private evaluateSelfScaleCandidate(
    s0: number,
    s1: number,
    anchor: 'feet' | 'center'
  ): { ok: boolean; center: THREE.Vector3; reason: string } {
    const dims0 = this.player.getCapsuleDimensions();
    const center0 = this.player.getCenterPos();
    const r0 = dims0.radius;
    const hh0 = dims0.halfHeight;
    const r1 = (r0 / s0) * s1;
    const hh1 = (hh0 / s0) * s1;

    const center1 = center0.clone();
    if (anchor === 'feet') {
      center1.y += hh1 + r1 - (hh0 + r0);
    }

    const groundY = getTerrainHeight(center1.x, center1.z);
    if (center1.y - (hh1 + r1) < groundY - 0.04) {
      center1.y = groundY + hh1 + r1 - 0.02;
    }

    if (s1 <= s0 + 1e-5) {
      return { ok: true, center: center1, reason: '' };
    }

    const skinR = Math.min(0.035, 0.02 * s1);
    const skinH = Math.min(0.035, 0.02 * s1);
    const probeShape = new RAPIER.Capsule(
      Math.max(0.03, hh1 - skinH),
      Math.max(0.03, r1 - skinR)
    );
    // Slight upward nudge matches player KCC ground clearance when standing flush on floor
    const testCenter = center1.clone();
    testCenter.y += Math.min(0.04, 0.022 * s1);

    const pColHandle = this.player.getColliderHandle();
    const pBodyHandle = this.player.getBody().handle;
    let blocked = false;
    let reason = 'Not enough room';

    this.physics.world.intersectionsWithShape(
      testCenter,
      IDENTITY_QUAT,
      probeShape,
      (col) => {
        if (col.isSensor()) return true;
        if (col.handle === pColHandle || col.parent()?.handle === pBodyHandle) return true;
        const hitEnt = this.physics.getEntityByCollider(col);
        if (hitEnt && hitEnt.currPos.y + hitEnt.assembly.max.y < center0.y - hh0 - r0 + 0.08) {
          return true;
        }
        blocked = true;
        reason = 'No clearance to grow';
        return false;
      },
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS
    );

    return { ok: !blocked, center: center1, reason };
  }

  private commitSelfScale(
    requestedScale: number,
    kind: 'grow' | 'shrink' | 'restore',
    immediate: boolean
  ): boolean {
    const s0 = this.player.scale;
    const minP = Math.min(this.settings.minPlayerScale, s0, 1);
    const maxP = Math.max(this.settings.maxPlayerScale, s0, 1);
    const target = THREE.MathUtils.clamp(requestedScale, minP, maxP);
    if (Math.abs(target - s0) < 1e-4) return false;

    const anchor: 'feet' | 'center' = this.isPlayerGroundedForScale() ? 'feet' : 'center';
    let nextScale = target;
    let evalRes = this.evaluateSelfScaleCandidate(s0, nextScale, anchor);
    let wasBlocked = false;

    if (!evalRes.ok && target > s0) {
      let lo = s0;
      let hi = target;
      let bestS = s0;

      for (let i = 0; i < 8; i++) {
        const mid = (lo + hi) * 0.5;
        const probe = this.evaluateSelfScaleCandidate(s0, mid, anchor);
        if (probe.ok) {
          lo = mid;
          bestS = mid;
          evalRes = probe;
        } else {
          hi = mid;
        }
      }

      if (bestS - s0 < 0.012) {
        this.blockedSelfPreview = { center: evalRes.center, scale: target };
        this.notifyBlocked(evalRes.reason, evalRes.center, Math.max(0.6, target * 0.9));
        return false;
      }

      wasBlocked = true;
      nextScale = bestS;
    }

    this.blockedSelfPreview = null;
    this.player.setScale(nextScale, anchor);
    this.updateCarryContext();

    this.poseAction = nextScale >= s0 ? 'grow' : 'shrink';
    this.poseAge = 0;

    const center = this.player.getCenterPos();
    if (immediate || this.pulseCooldown <= 0) {
      this.effects.spawnPulse(
        center,
        Math.max(0.45, nextScale * 0.85),
        kind,
        this.settings.effectIntensity,
        this.reducedEffects
      );
      this.pulseCooldown = PULSE_INTERVAL;
    }

    if (immediate || this.audioHoldCooldown <= 0) {
      this.audio.playSizeCue(kind, nextScale);
      this.audioHoldCooldown = AUDIO_HOLD_INTERVAL;
    }

    if (wasBlocked) {
      this.blockedReason = 'Clamped at overhead/wall clearance';
      this.blockedTimer = 0.55;
    } else {
      this.blockedTimer = 0;
      this.blockedReason = '';
    }

    if (immediate) {
    }

    return true;
  }

  private syncExistingEntityMassPolicy(): void {
    for (const ent of this.physics.entities.values()) {
      const state = ent.scaleState;
      if (!state || state.massPolicy === this.settings.massPolicy) continue;
      for (let i = 0; i < ent.colliders.length; i++) {
        const col = ent.colliders[i];
        const spec = state.baselineDescs[Math.min(i, state.baselineDescs.length - 1)];
        if (this.settings.massPolicy === 'density') {
          col.setDensity(spec.density);
        } else {
          col.setMass(spec.baseMass);
        }
      }
      state.massPolicy = this.settings.massPolicy;
      ent.body.recomputeMassPropertiesFromColliders();
      ent.body.wakeUp();
    }
  }

  private notifyBlocked(reason: string, worldPos: THREE.Vector3, radius: number): void {
    this.blockedReason = reason;
    this.blockedTimer = 0.55;
    this.showFeedback(reason, 700);
    if (this.blockedNoticeCooldown <= 0) {
      this.blockedNoticeCooldown = BLOCKED_COOLDOWN;
      this.audio.playSizeCue('blocked', this.player.scale);
      this.effects.spawnPulse(worldPos, radius, 'blocked', this.settings.effectIntensity, this.reducedEffects);
    }
  }

  private describeRejectedTarget(res: TargetAcquisitionResult | null): string {
    if (!res) return 'Aim at a movable object';
    switch (res.reason) {
      case 'anchored':
        return 'That structure is secured';
      case 'range':
        return 'Target out of range';
      case 'blocked':
        return 'Line of sight blocked';
      case 'held':
        return 'Drop held item first';
      default:
        return 'No resizable object aimed';
    }
  }

  private showFeedback(message: string, durationMs = 700): void {
    this.feedback = { message, untilMs: performance.now() + durationMs };
  }
}
