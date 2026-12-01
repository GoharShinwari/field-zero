import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { CONFIG, SwapMomentumMode, SwapSettings } from './config';
import { describeEntity, PhysicalCarrySystem } from './physicalCarry';
import { PhysicsRegistry, SliceableEntity } from './physics';
import { PlayerController } from './player';
import { RelocationService } from './relocation';
import { getTerrainHeight, isInWaterZone } from './terrain';

export interface EntityRef {
  id: number;
  generation: number;
  worldGeneration: number;
}

export type ParticipantRef =
  | { kind: 'player' }
  | { kind: 'entity'; ref: EntityRef };

export type SlotKind = 'supported' | 'air';

export interface SwapSlot {
  kind: SlotKind;
  anchor: THREE.Vector3;
  normal: THREE.Vector3;
  supportColliderHandle?: number;
}

export interface LocalShapeEntry {
  collider: RAPIER.Collider;
  shape: RAPIER.Shape;
  localOffset: THREE.Vector3;
  localQuat: THREE.Quaternion;
}

export interface ShapeWorldPose {
  shape: RAPIER.Shape;
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
}

export interface SwapBodyMove {
  participant: ParticipantRef;
  label: string;
  oldPos: THREE.Vector3;
  oldQuat: THREE.Quaternion;
  newPos: THREE.Vector3;
  newQuat: THREE.Quaternion;
  oldLinvel: THREE.Vector3;
  oldAngvel: THREE.Vector3;
  newLinvel: THREE.Vector3;
  newAngvel: THREE.Vector3;
  sourceSlot: SwapSlot;
  destSlot: SwapSlot;
  shapes: ShapeWorldPose[];
  heldMove?: {
    entityId: number;
    entityGeneration: number;
    oldPos: THREE.Vector3;
    oldQuat: THREE.Quaternion;
    newPos: THREE.Vector3;
    newQuat: THREE.Quaternion;
    shapes: ShapeWorldPose[];
  };
}

export interface SwapPlan {
  isRemote: boolean;
  worldGeneration: number;
  momentumMode: SwapMomentumMode;
  moveA: SwapBodyMove;
  moveB: SwapBodyMove;
  distanceFromPlayerA: number;
  distanceFromPlayerB: number;
  pairSpan: number;
}

export type SwapFailureReason =
  | 'no_target'
  | 'out_of_range'
  | 'pair_too_far'
  | 'target_anchored'
  | 'target_too_large'
  | 'target_too_heavy'
  | 'target_held'
  | 'player_blocked'
  | 'target_blocked'
  | 'held_blocked'
  | 'a_obstructed'
  | 'blocked_los'
  | 'target_lost'
  | 'overlap_pair'
  | 'outside_world'
  | 'unstable_support'
  | 'cooldown'
  | 'same_target'
  | 'missing_body';

export type SwapResolution =
  | { ok: true; plan: SwapPlan }
  | {
      ok: false;
      reason: SwapFailureReason;
      label: string;
      failedSide?: 'A' | 'B' | 'held' | 'pair';
      candidateA?: THREE.Vector3;
      candidateB?: THREE.Vector3;
      entityA?: SliceableEntity;
      entityB?: SliceableEntity;
      distance?: number;
    };

export interface TargetAcquisition {
  found: boolean;
  entity?: SliceableEntity;
  ref?: EntityRef;
  label?: string;
  hitPoint?: THREE.Vector3;
  distance?: number;
  assisted?: boolean;
  reason?: SwapFailureReason;
  reasonLabel?: string;
}

export interface SwapCommitEvent {
  isRemote: boolean;
  momentumMode: SwapMomentumMode;
  aLabel: string;
  bLabel: string;
  aOldPos: THREE.Vector3;
  aNewPos: THREE.Vector3;
  aOldSlot: SwapSlot;
  aNewSlot: SwapSlot;
  aRadius: number;
  bOldPos: THREE.Vector3;
  bNewPos: THREE.Vector3;
  bOldSlot: SwapSlot;
  bNewSlot: SwapSlot;
  bRadius: number;
  playerFacingYaw: number;
  carriedEntityId?: number;
  aEntityId?: number;
  bEntityId?: number;
}

const UP = new THREE.Vector3(0, 1, 0);
const DOWN = { x: 0, y: -1, z: 0 };
const _mat4 = new THREE.Matrix4();
const _tmpVec = new THREE.Vector3();
const _tmpQuat = new THREE.Quaternion();
const _invQuat = new THREE.Quaternion();

export function makeEntityRef(ent: SliceableEntity, worldGeneration: number): EntityRef {
  return {
    id: ent.id,
    generation: ent.generation,
    worldGeneration,
  };
}

/**
 * Compute exact minimum Y offset relative to a shape's center under world rotation `worldQuat`.
 */
export function computeShapeMinYOffset(shape: RAPIER.Shape, worldQuat: THREE.Quaternion): number {
  const t = shape.type;
  if (t === RAPIER.ShapeType.Ball) {
    return -(shape as RAPIER.Ball).radius;
  }
  if (t === RAPIER.ShapeType.Capsule) {
    const cap = shape as RAPIER.Capsule;
    const axis = _tmpVec.set(0, cap.halfHeight, 0).applyQuaternion(worldQuat);
    return -(Math.abs(axis.y) + cap.radius);
  }
  if (t === RAPIER.ShapeType.Cylinder || t === RAPIER.ShapeType.RoundCylinder) {
    const cyl = shape as RAPIER.Cylinder;
    const border =
      t === RAPIER.ShapeType.RoundCylinder ? (shape as RAPIER.RoundCylinder).borderRadius : 0;
    const axis = _tmpVec.set(0, 1, 0).applyQuaternion(worldQuat);
    const radial = Math.sqrt(Math.max(0, 1 - axis.y * axis.y));
    return -(cyl.halfHeight * Math.abs(axis.y) + cyl.radius * radial + border);
  }
  if (t === RAPIER.ShapeType.Cuboid || t === RAPIER.ShapeType.RoundCuboid) {
    const cub = shape as RAPIER.Cuboid;
    const border =
      t === RAPIER.ShapeType.RoundCuboid ? (shape as RAPIER.RoundCuboid).borderRadius : 0;
    const m = _mat4.makeRotationFromQuaternion(worldQuat).elements;
    const hy =
      cub.halfExtents.x * Math.abs(m[1]) +
      cub.halfExtents.y * Math.abs(m[5]) +
      cub.halfExtents.z * Math.abs(m[9]);
    return -(hy + border);
  }
  if (t === RAPIER.ShapeType.ConvexPolyhedron || t === RAPIER.ShapeType.RoundConvexPolyhedron) {
    const poly = shape as RAPIER.ConvexPolyhedron;
    const border =
      t === RAPIER.ShapeType.RoundConvexPolyhedron
        ? (shape as RAPIER.RoundConvexPolyhedron).borderRadius
        : 0;
    const verts = poly.vertices;
    if (verts && verts.length >= 3) {
      const m = _mat4.makeRotationFromQuaternion(worldQuat).elements;
      const m10 = m[1];
      const m11 = m[5];
      const m12 = m[9];
      let minY = Infinity;
      for (let i = 0; i < verts.length; i += 3) {
        const y = m10 * verts[i] + m11 * verts[i + 1] + m12 * verts[i + 2];
        if (y < minY) minY = y;
      }
      if (Number.isFinite(minY)) return minY - border;
    }
  }
  if (t === RAPIER.ShapeType.Cone || t === RAPIER.ShapeType.RoundCone) {
    const cone = shape as RAPIER.Cone;
    const border = t === RAPIER.ShapeType.RoundCone ? (shape as RAPIER.RoundCone).borderRadius : 0;
    const axis = _tmpVec.set(0, 1, 0).applyQuaternion(worldQuat);
    const radial = Math.sqrt(Math.max(0, 1 - axis.y * axis.y));
    const tipY = cone.halfHeight * axis.y;
    const baseMinY = -cone.halfHeight * axis.y - cone.radius * radial;
    return Math.min(tipY, baseMinY) - border;
  }
  return -0.25;
}

export function extractBodyLocalShapes(body: RAPIER.RigidBody): LocalShapeEntry[] {
  const bPos = body.translation();
  const bRot = body.rotation();
  const bodyPos = new THREE.Vector3(bPos.x, bPos.y, bPos.z);
  const bodyQuat = new THREE.Quaternion(bRot.x, bRot.y, bRot.z, bRot.w).normalize();
  const invBody = _invQuat.copy(bodyQuat).invert();

  const list: LocalShapeEntry[] = [];
  const count = body.numColliders();
  for (let i = 0; i < count; i++) {
    const col = body.collider(i);
    if (!col.isValid() || col.isSensor()) continue;
    const cPos = col.translation();
    const cRot = col.rotation();
    const localOffset = new THREE.Vector3(
      cPos.x - bodyPos.x,
      cPos.y - bodyPos.y,
      cPos.z - bodyPos.z
    ).applyQuaternion(invBody);
    const localQuat = new THREE.Quaternion(cRot.x, cRot.y, cRot.z, cRot.w)
      .normalize()
      .premultiply(invBody);
    list.push({
      collider: col,
      shape: col.shape,
      localOffset,
      localQuat,
    });
  }
  return list;
}

export function computeBodyMinYOffset(
  localShapes: LocalShapeEntry[],
  bodyQuat: THREE.Quaternion
): number {
  let minY = Infinity;
  for (const entry of localShapes) {
    const worldOffset = _tmpVec.copy(entry.localOffset).applyQuaternion(bodyQuat);
    const worldQuat = _tmpQuat.copy(bodyQuat).multiply(entry.localQuat);
    const shapeMinY = computeShapeMinYOffset(entry.shape, worldQuat);
    const total = worldOffset.y + shapeMinY;
    if (total < minY) minY = total;
  }
  return Number.isFinite(minY) ? minY : -0.25;
}

export function buildProspectiveShapes(
  localShapes: LocalShapeEntry[],
  bodyPos: THREE.Vector3,
  bodyQuat: THREE.Quaternion
): ShapeWorldPose[] {
  return localShapes.map((entry) => ({
    shape: entry.shape,
    position: entry.localOffset.clone().applyQuaternion(bodyQuat).add(bodyPos),
    quaternion: bodyQuat.clone().multiply(entry.localQuat),
  }));
}

export function testProspectiveShapeSetsIntersect(
  shapesA: ShapeWorldPose[],
  shapesB: ShapeWorldPose[]
): boolean {
  for (const sa of shapesA) {
    const rotA = { x: sa.quaternion.x, y: sa.quaternion.y, z: sa.quaternion.z, w: sa.quaternion.w };
    for (const sb of shapesB) {
      const rotB = { x: sb.quaternion.x, y: sb.quaternion.y, z: sb.quaternion.z, w: sb.quaternion.w };
      if (sa.shape.intersectsShape(sa.position, rotA, sb.shape, sb.position, rotB)) {
        return true;
      }
    }
  }
  return false;
}

export function computeExchangeVelocities(
  vA: THREE.Vector3,
  wA: THREE.Vector3,
  vB: THREE.Vector3,
  wB: THREE.Vector3,
  destSlotA: SwapSlot,
  destSlotB: SwapSlot,
  policy: SwapMomentumMode,
  maxSpeed = CONFIG.swap.maxTransferSpeed
): { newVA: THREE.Vector3; newWA: THREE.Vector3; newVB: THREE.Vector3; newWB: THREE.Vector3 } {
  const newVA = new THREE.Vector3();
  const newVB = new THREE.Vector3();
  const newWA = new THREE.Vector3();
  const newWB = new THREE.Vector3();

  if (policy === 'own') {
    newVA.copy(vA);
    newVB.copy(vB);
    newWA.copy(wA);
    newWB.copy(wB);
  } else if (policy === 'exchange') {
    newVA.copy(vB).clampLength(0, maxSpeed);
    newVB.copy(vA).clampLength(0, maxSpeed);
    newWA.copy(wA);
    newWB.copy(wB);
  } else {
    newVA.set(0, 0, 0);
    newVB.set(0, 0, 0);
    newWA.set(0, 0, 0);
    newWB.set(0, 0, 0);
  }

  // Strip only inward normal component upon supported arrival to prevent immediate penetration/bounce.
  if (destSlotA.kind === 'supported') {
    const vnA = newVA.dot(destSlotA.normal);
    if (vnA < 0) {
      newVA.addScaledVector(destSlotA.normal, -vnA);
    }
  }
  if (destSlotB.kind === 'supported') {
    const vnB = newVB.dot(destSlotB.normal);
    if (vnB < 0) {
      newVB.addScaledVector(destSlotB.normal, -vnB);
    }
  }

  return { newVA, newWA, newVB, newWB };
}

function isVectorFinite(v: { x: number; y: number; z: number }): boolean {
  return Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}

function isQuatFinite(q: { x: number; y: number; z: number; w: number }): boolean {
  return (
    Number.isFinite(q.x) &&
    Number.isFinite(q.y) &&
    Number.isFinite(q.z) &&
    Number.isFinite(q.w) &&
    q.x * q.x + q.y * q.y + q.z * q.z + q.w * q.w > 1e-6
  );
}

export class SwapValidationService {
  private readonly physics: PhysicsRegistry;
  private readonly player: PlayerController;
  private readonly carry: PhysicalCarrySystem;
  private readonly relocation: RelocationService;

  constructor(
    physics: PhysicsRegistry,
    player: PlayerController,
    carry: PhysicalCarrySystem,
    relocation: RelocationService
  ) {
    this.physics = physics;
    this.player = player;
    this.carry = carry;
    this.relocation = relocation;
  }

  public checkEntityEligibility(
    ent: SliceableEntity | undefined,
    settings: SwapSettings
  ): { ok: true; entity: SliceableEntity } | { ok: false; reason: SwapFailureReason; label: string } {
    if (!ent || !this.physics.isEntityValid(ent.id, ent.generation)) {
      return { ok: false, reason: 'target_lost', label: 'Target no longer exists' };
    }
    if (!ent.body.isValid() || ent.colliders.length === 0) {
      return { ok: false, reason: 'target_lost', label: 'Target unavailable' };
    }
    if (this.physics.getHeldEntityId() === ent.id || this.carry.getHeldEntity()?.id === ent.id) {
      return { ok: false, reason: 'target_held', label: 'Target held' };
    }
    if (ent.isFixed || !ent.body.isDynamic()) {
      return { ok: false, reason: 'target_anchored', label: 'Target anchored' };
    }
    if (ent.temporallyFrozen || this.physics.hasBodyJoints(ent.body)) {
      return { ok: false, reason: 'target_anchored', label: ent.temporallyFrozen ? 'Frozen in time' : 'Target attached by a joint' };
    }
    if (this.physics.isSupportNodeIntact(ent.supportNodeId)) {
      return { ok: false, reason: 'target_anchored', label: 'Target anchored' };
    }
    if (ent.colliders.length > CONFIG.swap.maxShapesPerBody) {
      return { ok: false, reason: 'target_too_large', label: 'Target too complex' };
    }

    const pos = ent.body.translation();
    const rot = ent.body.rotation();
    const lv = ent.body.linvel();
    const av = ent.body.angvel();
    if (!isVectorFinite(pos) || !isQuatFinite(rot) || !isVectorFinite(lv) || !isVectorFinite(av)) {
      return { ok: false, reason: 'target_lost', label: 'Target unavailable' };
    }

    const mass = ent.body.mass();
    if (!Number.isFinite(mass) || mass <= 0) {
      return { ok: false, reason: 'target_anchored', label: 'Target anchored' };
    }
    if (mass > settings.maxMass) {
      return { ok: false, reason: 'target_too_heavy', label: 'Target too heavy' };
    }

    const sx = ent.assembly.max.x - ent.assembly.min.x;
    const sy = ent.assembly.max.y - ent.assembly.min.y;
    const sz = ent.assembly.max.z - ent.assembly.min.z;
    const maxDim = Math.max(sx, sy, sz);
    if (maxDim > settings.maxDimension) {
      return { ok: false, reason: 'target_too_large', label: 'Target too large' };
    }

    return { ok: true, entity: ent };
  }

  public hasPlayerLosToEntity(
    ent: SliceableEntity,
    playerEye: THREE.Vector3,
    extraExclude?: ReadonlySet<number>
  ): boolean {
    const pos = ent.body.translation();
    const center = new THREE.Vector3(pos.x, pos.y, pos.z);
    const bodyHandle = ent.body.handle;

    if (this.relocation.hasPlayerLineOfSight(playerEye, center, undefined, extraExclude, bodyHandle)) {
      return true;
    }

    // Check every child collider center for compound entities (tabletops, legs, branches, etc.)
    for (const col of ent.colliders) {
      if (!col.isValid() || col.isSensor()) continue;
      const cp = col.translation();
      if (
        this.relocation.hasPlayerLineOfSight(
          playerEye,
          new THREE.Vector3(cp.x, cp.y, cp.z),
          undefined,
          extraExclude,
          bodyHandle
        )
      ) {
        return true;
      }
    }

    const sizeX = Math.max(0.1, (ent.assembly.max.x - ent.assembly.min.x) * 0.35);
    const sizeY = Math.max(0.1, (ent.assembly.max.y - ent.assembly.min.y) * 0.35);
    const sizeZ = Math.max(0.1, (ent.assembly.max.z - ent.assembly.min.z) * 0.35);

    const samples = [
      new THREE.Vector3(center.x, center.y + sizeY, center.z),
      new THREE.Vector3(center.x + sizeX, center.y, center.z),
      new THREE.Vector3(center.x - sizeX, center.y, center.z),
      new THREE.Vector3(center.x, center.y, center.z + sizeZ),
      new THREE.Vector3(center.x, center.y, center.z - sizeZ),
    ];
    for (const pt of samples) {
      if (this.relocation.hasPlayerLineOfSight(playerEye, pt, undefined, extraExclude, bodyHandle)) {
        return true;
      }
    }
    return false;
  }

  public acquireTargetAtCrosshair(
    aimOrigin: THREE.Vector3,
    aimDir: THREE.Vector3,
    settings: SwapSettings,
    previousHoveredId?: number | null
  ): TargetAcquisition {
    const playerBody = this.player.getBody();
    const playerCollider = this.player.getCollider();
    if (!playerBody || !playerCollider) {
      return { found: false, reason: 'missing_body', reasonLabel: 'Unavailable' };
    }

    const playerCenter = this.player.getCenterPos(new THREE.Vector3());
    const playerEye = this.player.getEyePosition(new THREE.Vector3());
    const heldId = this.carry.getHeldEntity()?.body.handle;
    const camToPlayer = aimOrigin.distanceTo(playerCenter);
    const maxRayDist = camToPlayer + settings.range + 25;

    const hit = this.castForwardCameraRay(
      aimOrigin,
      aimDir,
      maxRayDist,
      playerEye,
      playerCollider,
      playerBody,
      heldId
    );

    if (hit) {
      const hitPoint = aimOrigin.clone().addScaledVector(aimDir, hit.timeOfImpact);
      const hitEnt = this.physics.getEntityByCollider(hit.collider);
      if (hitEnt) {
        const elig = this.checkEntityEligibility(hitEnt, settings);
        if (!elig.ok) {
          return {
            found: false,
            entity: hitEnt,
            label: describeEntity(hitEnt),
            hitPoint,
            distance: playerCenter.distanceTo(hitPoint),
            reason: elig.reason,
            reasonLabel: elig.label,
          };
        }

        const entPos = hitEnt.body.translation();
        const dist = playerCenter.distanceTo(new THREE.Vector3(entPos.x, entPos.y, entPos.z));
        if (dist > settings.range) {
          return {
            found: false,
            entity: hitEnt,
            label: describeEntity(hitEnt),
            hitPoint,
            distance: dist,
            reason: 'out_of_range',
            reasonLabel: 'Out of range',
          };
        }

        const losHit =
          this.relocation.hasPlayerLineOfSight(playerEye, hitPoint, hit.collider.handle) ||
          this.hasPlayerLosToEntity(hitEnt, playerEye);
        if (!losHit) {
          return {
            found: false,
            entity: hitEnt,
            label: describeEntity(hitEnt),
            hitPoint,
            distance: dist,
            reason: 'blocked_los',
            reasonLabel: 'Blocked',
          };
        }

        return {
          found: true,
          entity: hitEnt,
          ref: makeEntityRef(hitEnt, this.physics.worldGeneration),
          label: describeEntity(hitEnt),
          hitPoint,
          distance: dist,
          assisted: false,
        };
      }
    }

    // Bounded small-object assist cone only if direct hit was not a swap entity.
    if (settings.targetAssist !== 'off') {
      const coneDeg =
        settings.targetAssist === 'narrow'
          ? CONFIG.swap.assistAngleNarrowDeg
          : CONFIG.swap.assistAngleStandardDeg;
      const cosThresh = Math.cos((coneDeg * Math.PI) / 180);
      const maxHitToi = hit ? hit.timeOfImpact : maxRayDist;

      let best: {
        entity: SliceableEntity;
        score: number;
        dist: number;
        pos: THREE.Vector3;
      } | null = null;
      let checked = 0;

      for (const ent of this.physics.entities.values()) {
        if (ent.isFixed) continue;
        if (++checked > 64 && best) break;
        const elig = this.checkEntityEligibility(ent, settings);
        if (!elig.ok) continue;

        const tPos = ent.body.translation();
        const entPos = new THREE.Vector3(tPos.x, tPos.y, tPos.z);
        const dist = playerCenter.distanceTo(entPos);
        if (dist > settings.range || dist < 0.2) continue;

        const toEnt = entPos.clone().sub(aimOrigin);
        const projT = toEnt.dot(aimDir);
        if (projT <= 0.2 || projT > maxHitToi + ent.assembly.boundingRadius * 0.55) continue;

        const aheadOfEye = entPos.clone().sub(playerEye).dot(aimDir);
        if (aheadOfEye < 0.1) continue;

        const toLen = toEnt.length();
        const cosAngle = toEnt.dot(aimDir) / Math.max(1e-5, toLen);
        if (cosAngle < cosThresh) continue;

        // Verify direct camera ray toward entity center isn't blocked by opaque world geometry.
        const camDirToEnt = toEnt.divideScalar(Math.max(1e-5, toLen));
        const camCheck = this.physics.world.castRay(
          new RAPIER.Ray(aimOrigin, camDirToEnt),
          Math.max(0.05, toLen - 0.05),
          true,
          RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
          undefined,
          playerCollider,
          playerBody,
          (col) => {
            const p = col.parent();
            return !p || (p.handle !== heldId && p.handle !== ent.body.handle);
          }
        );
        if (camCheck && camCheck.timeOfImpact < toLen - ent.assembly.boundingRadius * 0.9) {
          continue;
        }

        if (!this.hasPlayerLosToEntity(ent, playerEye)) continue;

        const angleRad = Math.acos(THREE.MathUtils.clamp(cosAngle, -1, 1));
        const hyst = ent.id === previousHoveredId ? 0.85 : 1.0;
        const score = angleRad * hyst + dist * 0.00015;
        if (!best || score < best.score) {
          best = { entity: ent, score, dist, pos: entPos };
        }
      }

      if (best) {
        return {
          found: true,
          entity: best.entity,
          ref: makeEntityRef(best.entity, this.physics.worldGeneration),
          label: describeEntity(best.entity),
          hitPoint: best.pos,
          distance: best.dist,
          assisted: true,
        };
      }
    }

    return {
      found: false,
      reason: 'no_target',
      reasonLabel: 'No target',
    };
  }

  public planSelfSwap(
    targetRef: EntityRef,
    settings: SwapSettings
  ): SwapResolution {
    const playerBody = this.player.getBody();
    const playerCollider = this.player.getCollider();
    if (!playerBody || !playerCollider) {
      return { ok: false, reason: 'missing_body', label: 'Unavailable' };
    }

    if (targetRef.worldGeneration !== this.physics.worldGeneration) {
      return { ok: false, reason: 'target_lost', label: 'Target no longer exists' };
    }

    const ent = this.physics.entities.get(targetRef.id);
    const elig = this.checkEntityEligibility(ent, settings);
    if (!elig.ok) {
      return { ok: false, reason: elig.reason, label: elig.label, failedSide: 'B' };
    }
    const targetEnt = elig.entity;
    if (targetEnt.generation < targetRef.generation) {
      return { ok: false, reason: 'target_lost', label: 'Target no longer exists', failedSide: 'B' };
    }
    const targetLabel = describeEntity(targetEnt);

    const playerCenter = this.player.getCenterPos(new THREE.Vector3());
    const playerEye = this.player.getEyePosition(new THREE.Vector3());
    const tPosRaw = targetEnt.body.translation();
    const targetPos = new THREE.Vector3(tPosRaw.x, tPosRaw.y, tPosRaw.z);
    const dist = playerCenter.distanceTo(targetPos);

    if (dist > settings.range) {
      return {
        ok: false,
        reason: 'out_of_range',
        label: 'Out of range',
        failedSide: 'B',
        candidateB: targetPos,
        entityB: targetEnt,
        distance: dist,
      };
    }

    if (!this.hasPlayerLosToEntity(targetEnt, playerEye)) {
      return {
        ok: false,
        reason: 'blocked_los',
        label: 'Blocked',
        failedSide: 'B',
        candidateB: targetPos,
        entityB: targetEnt,
        distance: dist,
      };
    }

    const held = this.carry.getHeldStateSnapshot();
    const departingHandles = new Set<number>([playerBody.handle, targetEnt.body.handle]);
    if (held) departingHandles.add(held.entity.body.handle);

    const playerSlot = this.classifyPlayerSlot(playerCenter, departingHandles);
    const targetLocalShapes = extractBodyLocalShapes(targetEnt.body);
    const tRotRaw = targetEnt.body.rotation();
    const targetQuat = new THREE.Quaternion(tRotRaw.x, tRotRaw.y, tRotRaw.z, tRotRaw.w).normalize();
    const targetSlot = this.classifyEntitySlot(
      targetEnt,
      targetPos,
      targetQuat,
      targetLocalShapes,
      departingHandles
    );

    return this.validateAndBuildPlan({
      isRemote: false,
      settings,
      departingHandles,
      a: { kind: 'player', center: playerCenter, slot: playerSlot, held },
      b: {
        kind: 'entity',
        entity: targetEnt,
        label: targetLabel,
        pos: targetPos,
        quat: targetQuat,
        localShapes: targetLocalShapes,
        slot: targetSlot,
      },
      distA: 0,
      distB: dist,
      pairSpan: dist,
    });
  }

  public planRemoteSwap(
    refA: EntityRef,
    refB: EntityRef,
    settings: SwapSettings
  ): SwapResolution {
    if (
      refA.worldGeneration !== this.physics.worldGeneration ||
      refB.worldGeneration !== this.physics.worldGeneration
    ) {
      return { ok: false, reason: 'target_lost', label: 'Target no longer exists' };
    }
    if (refA.id === refB.id) {
      return { ok: false, reason: 'same_target', label: 'Select a different target' };
    }

    const entA = this.physics.entities.get(refA.id);
    const eligA = this.checkEntityEligibility(entA, settings);
    if (!eligA.ok) {
      return { ok: false, reason: eligA.reason, label: eligA.label, failedSide: 'A' };
    }
    const entB = this.physics.entities.get(refB.id);
    const eligB = this.checkEntityEligibility(entB, settings);
    if (!eligB.ok) {
      return { ok: false, reason: eligB.reason, label: eligB.label, failedSide: 'B' };
    }

    const entityA = eligA.entity;
    const entityB = eligB.entity;
    if (entityA.generation < refA.generation || entityB.generation < refB.generation) {
      return {
        ok: false,
        reason: 'target_lost',
        label: 'Target no longer exists',
        failedSide: entityA.generation < refA.generation ? 'A' : 'B',
      };
    }
    if (entityA.body.handle === entityB.body.handle) {
      return { ok: false, reason: 'same_target', label: 'Select a different target' };
    }

    const playerCenter = this.player.getCenterPos(new THREE.Vector3());
    const playerEye = this.player.getEyePosition(new THREE.Vector3());

    const pA = entityA.body.translation();
    const posA = new THREE.Vector3(pA.x, pA.y, pA.z);
    const qA = entityA.body.rotation();
    const quatA = new THREE.Quaternion(qA.x, qA.y, qA.z, qA.w).normalize();

    const pB = entityB.body.translation();
    const posB = new THREE.Vector3(pB.x, pB.y, pB.z);
    const qB = entityB.body.rotation();
    const quatB = new THREE.Quaternion(qB.x, qB.y, qB.z, qB.w).normalize();

    const distA = playerCenter.distanceTo(posA);
    const distB = playerCenter.distanceTo(posB);
    const pairSpan = posA.distanceTo(posB);

    if (distA > settings.range) {
      return {
        ok: false,
        reason: 'out_of_range',
        label: 'A out of range',
        failedSide: 'A',
        candidateA: posA,
        candidateB: posB,
        entityA,
        entityB,
        distance: distA,
      };
    }
    if (distB > settings.range) {
      return {
        ok: false,
        reason: 'out_of_range',
        label: 'B out of range',
        failedSide: 'B',
        candidateA: posA,
        candidateB: posB,
        entityA,
        entityB,
        distance: distB,
      };
    }
    if (pairSpan > settings.pairSpan) {
      return {
        ok: false,
        reason: 'pair_too_far',
        label: 'Targets too far apart',
        failedSide: 'pair',
        candidateA: posA,
        candidateB: posB,
        entityA,
        entityB,
        distance: pairSpan,
      };
    }

    // Notice: player body is NOT departing in remote exchange, so player remains a physical blocker.
    if (!this.hasPlayerLosToEntity(entityA, playerEye)) {
      return {
        ok: false,
        reason: 'a_obstructed',
        label: 'A obstructed',
        failedSide: 'A',
        candidateA: posA,
        candidateB: posB,
        entityA,
        entityB,
        distance: distA,
      };
    }
    if (!this.hasPlayerLosToEntity(entityB, playerEye)) {
      return {
        ok: false,
        reason: 'blocked_los',
        label: 'B blocked',
        failedSide: 'B',
        candidateA: posA,
        candidateB: posB,
        entityA,
        entityB,
        distance: distB,
      };
    }

    const departingHandles = new Set<number>([entityA.body.handle, entityB.body.handle]);
    const shapesA = extractBodyLocalShapes(entityA.body);
    const shapesB = extractBodyLocalShapes(entityB.body);

    const slotA = this.classifyEntitySlot(entityA, posA, quatA, shapesA, departingHandles);
    const slotB = this.classifyEntitySlot(entityB, posB, quatB, shapesB, departingHandles);

    return this.validateAndBuildPlan({
      isRemote: true,
      settings,
      departingHandles,
      a: {
        kind: 'entity',
        entity: entityA,
        label: describeEntity(entityA),
        pos: posA,
        quat: quatA,
        localShapes: shapesA,
        slot: slotA,
      },
      b: {
        kind: 'entity',
        entity: entityB,
        label: describeEntity(entityB),
        pos: posB,
        quat: quatB,
        localShapes: shapesB,
        slot: slotB,
      },
      distA,
      distB,
      pairSpan,
    });
  }

  private validateAndBuildPlan(args: {
    isRemote: boolean;
    settings: SwapSettings;
    departingHandles: Set<number>;
    a:
      | {
          kind: 'player';
          center: THREE.Vector3;
          slot: SwapSlot;
          held: ReturnType<PhysicalCarrySystem['getHeldStateSnapshot']>;
        }
      | {
          kind: 'entity';
          entity: SliceableEntity;
          label: string;
          pos: THREE.Vector3;
          quat: THREE.Quaternion;
          localShapes: LocalShapeEntry[];
          slot: SwapSlot;
        };
    b: {
      kind: 'entity';
      entity: SliceableEntity;
      label: string;
      pos: THREE.Vector3;
      quat: THREE.Quaternion;
      localShapes: LocalShapeEntry[];
      slot: SwapSlot;
    };
    distA: number;
    distB: number;
    pairSpan: number;
  }): SwapResolution {
    const { isRemote, settings, departingHandles, a, b, distA, distB, pairSpan } = args;
    const strict = settings.slotAlignment === 'strict';

    // Resolve incoming pose for A -> B's slot
    const resA =
      a.kind === 'player'
        ? this.resolvePlayerIncomingMove(
            a.center,
            a.slot,
            b.slot,
            strict,
            departingHandles,
            a.held,
            b.pos
          )
        : this.resolveEntityIncomingMove(
            'A',
            a.entity,
            a.label,
            a.pos,
            a.quat,
            a.localShapes,
            a.slot,
            b.slot,
            strict,
            departingHandles,
            isRemote
          );

    if (!resA.ok) {
      return {
        ...resA.failure,
        entityA: a.kind === 'entity' ? a.entity : undefined,
        entityB: b.entity,
        distance: distB,
      };
    }

    // Resolve incoming pose for B -> A's slot
    const resB = this.resolveEntityIncomingMove(
      'B',
      b.entity,
      b.label,
      b.pos,
      b.quat,
      b.localShapes,
      b.slot,
      a.slot,
      strict,
      departingHandles,
      isRemote
    );

    if (!resB.ok) {
      return {
        ...resB.failure,
        entityA: a.kind === 'entity' ? a.entity : undefined,
        entityB: b.entity,
        distance: distB,
      };
    }

    const moveA = resA.move;
    const moveB = resB.move;

    // Explicit prospective pair clearance test: incoming A (and held!) vs incoming B
    if (testProspectiveShapeSetsIntersect(moveA.shapes, moveB.shapes)) {
      return {
        ok: false,
        reason: 'overlap_pair',
        label: 'Both destinations overlap',
        failedSide: 'pair',
        candidateA: moveA.newPos,
        candidateB: moveB.newPos,
        entityA: a.kind === 'entity' ? a.entity : undefined,
        entityB: b.entity,
        distance: distB,
      };
    }
    if (moveA.heldMove && testProspectiveShapeSetsIntersect(moveA.heldMove.shapes, moveB.shapes)) {
      return {
        ok: false,
        reason: 'held_blocked',
        label: 'Held item blocked',
        failedSide: 'held',
        candidateA: moveA.newPos,
        candidateB: moveB.newPos,
        entityA: a.kind === 'entity' ? a.entity : undefined,
        entityB: b.entity,
        distance: distB,
      };
    }

    // Compute canonical velocity policy
    const { newVA, newWA, newVB, newWB } = computeExchangeVelocities(
      moveA.oldLinvel,
      moveA.oldAngvel,
      moveB.oldLinvel,
      moveB.oldAngvel,
      moveA.destSlot,
      moveB.destSlot,
      settings.momentumMode
    );
    moveA.newLinvel.copy(newVA);
    moveA.newAngvel.copy(newWA);
    moveB.newLinvel.copy(newVB);
    moveB.newAngvel.copy(newWB);

    return {
      ok: true,
      plan: {
        isRemote,
        worldGeneration: this.physics.worldGeneration,
        momentumMode: settings.momentumMode,
        moveA,
        moveB,
        distanceFromPlayerA: distA,
        distanceFromPlayerB: distB,
        pairSpan,
      },
    };
  }

  private resolvePlayerIncomingMove(
    playerCenter: THREE.Vector3,
    sourceSlot: SwapSlot,
    targetSlot: SwapSlot,
    strict: boolean,
    departingHandles: Set<number>,
    held: ReturnType<PhysicalCarrySystem['getHeldStateSnapshot']>,
    targetCenterAnchor: THREE.Vector3
  ): { ok: true; move: SwapBodyMove } | { ok: false; failure: Extract<SwapResolution, { ok: false }> } {
    const dims = this.player.getCapsuleDimensions();
    const playerCollider = this.player.getCollider();
    const useSupported = !strict && targetSlot.kind === 'supported';

    const newCenter = useSupported
      ? new THREE.Vector3(
          targetSlot.anchor.x,
          targetSlot.anchor.y + dims.centerYFromFloor + CONFIG.swap.playerSkin,
          targetSlot.anchor.z
        )
      : targetCenterAnchor.clone();
    const newFeet = new THREE.Vector3(
      newCenter.x,
      newCenter.y - dims.centerYFromFloor,
      newCenter.z
    );

    if (!this.relocation.isPointInPlayableBounds(newCenter, newFeet, !useSupported)) {
      return {
        ok: false,
        failure: {
          ok: false,
          reason: 'outside_world',
          label: 'Outside bounds',
          failedSide: 'A',
          candidateA: newFeet,
        },
      };
    }

    if (useSupported) {
      const footCheck = this.relocation.checkPlayerFootprintSupport(
        newFeet,
        departingHandles,
        CONFIG.swap.minDynamicSupportMass
      );
      if (!footCheck.ok) {
        return {
          ok: false,
          failure: {
            ok: false,
            reason: 'unstable_support',
            label: 'Not enough room for you',
            failedSide: 'A',
            candidateA: newFeet,
          },
        };
      }
    }

    if (this.relocation.testPlayerCapsuleOccupied(newCenter, departingHandles)) {
      return {
        ok: false,
        failure: {
          ok: false,
          reason: 'player_blocked',
          label: 'Not enough room for you',
          failedSide: 'A',
          candidateA: newFeet,
        },
      };
    }

    const playerDelta = newCenter.clone().sub(playerCenter);
    let heldMove: SwapBodyMove['heldMove'];
    if (held) {
      if (!this.physics.isEntityValid(held.id, held.generation)) {
        return {
          ok: false,
          failure: { ok: false, reason: 'target_lost', label: 'Held item unavailable', failedSide: 'held' },
        };
      }
      const heldLocal = extractBodyLocalShapes(held.entity.body);
      const heldNewPos = held.safePos.clone().add(playerDelta);
      const heldNewQuat = held.safeQuat.clone();
      const heldMinY = computeBodyMinYOffset(heldLocal, heldNewQuat);
      const heldBottom = new THREE.Vector3(heldNewPos.x, heldNewPos.y + heldMinY, heldNewPos.z);
      if (!this.isEntityWithinWorldBounds(heldNewPos, heldBottom)) {
        return {
          ok: false,
          failure: {
            ok: false,
            reason: 'held_blocked',
            label: 'Held item blocked',
            failedSide: 'held',
            candidateA: newFeet,
          },
        };
      }
      const heldShapes = buildProspectiveShapes(heldLocal, heldNewPos, heldNewQuat);
      if (this.testShapesAgainstEnvironment(heldShapes, departingHandles)) {
        return {
          ok: false,
          failure: {
            ok: false,
            reason: 'held_blocked',
            label: 'Held item blocked',
            failedSide: 'held',
            candidateA: newFeet,
          },
        };
      }
      heldMove = {
        entityId: held.id,
        entityGeneration: held.generation,
        oldPos: held.safePos.clone(),
        oldQuat: held.safeQuat.clone(),
        newPos: heldNewPos,
        newQuat: heldNewQuat,
        shapes: heldShapes,
      };
    }

    const destSlot: SwapSlot = {
      kind: useSupported ? 'supported' : 'air',
      anchor: useSupported ? targetSlot.anchor.clone() : newCenter.clone(),
      normal: useSupported ? targetSlot.normal.clone() : UP.clone(),
      supportColliderHandle: targetSlot.supportColliderHandle,
    };

    const playerShapes: ShapeWorldPose[] = [
      {
        shape: playerCollider.shape,
        position: newCenter.clone(),
        quaternion: new THREE.Quaternion(),
      },
    ];

    const oldVel = this.player.getVelocity(new THREE.Vector3());

    return {
      ok: true,
      move: {
        participant: { kind: 'player' },
        label: 'You',
        oldPos: playerCenter.clone(),
        oldQuat: new THREE.Quaternion(),
        newPos: newCenter,
        newQuat: new THREE.Quaternion(),
        oldLinvel: oldVel,
        oldAngvel: new THREE.Vector3(),
        newLinvel: new THREE.Vector3(),
        newAngvel: new THREE.Vector3(),
        sourceSlot,
        destSlot,
        shapes: playerShapes,
        heldMove,
      },
    };
  }

  private resolveEntityIncomingMove(
    side: 'A' | 'B',
    entity: SliceableEntity,
    label: string,
    oldPos: THREE.Vector3,
    oldQuat: THREE.Quaternion,
    localShapes: LocalShapeEntry[],
    sourceSlot: SwapSlot,
    destSlotInput: SwapSlot,
    strict: boolean,
    departingHandles: Set<number>,
    isRemote: boolean
  ): { ok: true; move: SwapBodyMove } | { ok: false; failure: Extract<SwapResolution, { ok: false }> } {
    const useSupported = !strict && destSlotInput.kind === 'supported';
    const dMin = computeBodyMinYOffset(localShapes, oldQuat);

    const newPos = useSupported
      ? new THREE.Vector3(
          destSlotInput.anchor.x,
          destSlotInput.anchor.y - dMin + CONFIG.swap.supportedSkin,
          destSlotInput.anchor.z
        )
      : destSlotInput.anchor.clone();
    const newQuat = oldQuat.clone();

    const makeBlockedFailure = (
      reason: SwapFailureReason,
      msg: string
    ): Extract<SwapResolution, { ok: false }> => ({
      ok: false,
      reason,
      label: msg,
      failedSide: side,
      candidateA: side === 'A' ? newPos : undefined,
      candidateB: side === 'B' ? newPos : undefined,
    });

    const bottomWorld = new THREE.Vector3(newPos.x, newPos.y + dMin, newPos.z);
    const bounds = CONFIG.world.halfSize - CONFIG.swap.edgeInset;
    const extent = entity.assembly.boundingRadius;
    if (!this.isEntityWithinWorldBounds(newPos, bottomWorld) ||
      Math.abs(newPos.x) + extent > bounds || Math.abs(newPos.z) + extent > bounds) {
      return { ok: false, failure: makeBlockedFailure('outside_world', 'Outside bounds') };
    }

    let shapes = buildProspectiveShapes(localShapes, newPos, newQuat);
    let blocker = this.testShapesAgainstEnvironment(shapes, departingHandles);

    // Bounded <= 0.05m vertical slope tolerance ONLY if touching walkable floor at arrival.
    if (blocker && useSupported && CONFIG.swap.maxSlopeLift > 0) {
      const liftStep = 0.025;
      let cleared = false;
      for (let step = 1; step <= 2; step++) {
        const lift = liftStep * step;
        if (lift > CONFIG.swap.maxSlopeLift + 1e-4) break;
        const liftedPos = newPos.clone().setY(newPos.y + lift);
        const liftedBottom = new THREE.Vector3(liftedPos.x, liftedPos.y + dMin, liftedPos.z);
        if (!this.isEntityWithinWorldBounds(liftedPos, liftedBottom)) break;
        const liftedShapes = buildProspectiveShapes(localShapes, liftedPos, newQuat);
        if (!this.testShapesAgainstEnvironment(liftedShapes, departingHandles)) {
          newPos.copy(liftedPos);
          shapes = liftedShapes;
          blocker = null;
          cleared = true;
          break;
        }
      }
      if (!cleared) {
        const msg = isRemote
          ? `Not enough room for ${label}`
          : `Not enough room for ${label} at your position`;
        return { ok: false, failure: makeBlockedFailure('target_blocked', msg) };
      }
    } else if (blocker) {
      const msg = isRemote
        ? `Not enough room for ${label}`
        : `Not enough room for ${label} at your position`;
      return { ok: false, failure: makeBlockedFailure('target_blocked', msg) };
    }

    const lv = entity.body.linvel();
    const av = entity.body.angvel();
    const destSlot: SwapSlot = {
      kind: useSupported ? 'supported' : 'air',
      anchor: useSupported ? destSlotInput.anchor.clone() : newPos.clone(),
      normal: useSupported ? destSlotInput.normal.clone() : UP.clone(),
      supportColliderHandle: destSlotInput.supportColliderHandle,
    };

    return {
      ok: true,
      move: {
        participant: { kind: 'entity', ref: makeEntityRef(entity, this.physics.worldGeneration) },
        label,
        oldPos: oldPos.clone(),
        oldQuat: oldQuat.clone(),
        newPos,
        newQuat,
        oldLinvel: new THREE.Vector3(lv.x, lv.y, lv.z),
        oldAngvel: new THREE.Vector3(av.x, av.y, av.z),
        newLinvel: new THREE.Vector3(),
        newAngvel: new THREE.Vector3(),
        sourceSlot,
        destSlot,
        shapes,
      },
    };
  }

  private classifyPlayerSlot(
    playerCenter: THREE.Vector3,
    departingHandles: Set<number>
  ): SwapSlot {
    const dims = this.player.getCapsuleDimensions();
    const feetY = playerCenter.y - dims.centerYFromFloor;
    const v = this.player.getVelocity(_tmpVec);

    // If rapidly rising/falling and not grounded, player slot is airborne.
    if (!this.player.isGrounded() && Math.abs(v.y) > 2.2) {
      return { kind: 'air', anchor: playerCenter.clone(), normal: UP.clone() };
    }

    const r = dims.radius * 0.68;
    const probes: [number, number][] = [
      [0, 0],
      [r, 0],
      [-r, 0],
      [0, r],
      [0, -r],
    ];
    const probeTopY = feetY + 0.18;
    const maxRay = 0.18 + CONFIG.swap.supportProbeDown;

    let bestCenter: { y: number; normal: THREE.Vector3; handle: number } | null = null;
    let bestAny: { y: number; normal: THREE.Vector3; handle: number } | null = null;

    for (let i = 0; i < probes.length; i++) {
      const [ox, oz] = probes[i];
      const hit = this.physics.world.castRayAndGetNormal(
        new RAPIER.Ray({ x: playerCenter.x + ox, y: probeTopY, z: playerCenter.z + oz }, DOWN),
        maxRay,
        true,
        RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
        undefined,
        undefined,
        undefined,
        (col) => {
          if (col.isSensor()) return false;
          const p = col.parent();
          return !p || !departingHandles.has(p.handle);
        }
      );
      if (!hit || hit.normal.y < CONFIG.teleport.minFootprintNormalY) continue;
      const surfY = probeTopY - hit.timeOfImpact;
      if (Math.abs(surfY - feetY) > CONFIG.swap.supportProbeDown) continue;
      if (isInWaterZone(playerCenter.x + ox, playerCenter.z + oz) && surfY < CONFIG.world.waterLevel + 0.02) {
        continue;
      }
      const info = {
        y: surfY,
        normal: new THREE.Vector3(hit.normal.x, hit.normal.y, hit.normal.z).normalize(),
        handle: hit.collider.handle,
      };
      if (i === 0) bestCenter = info;
      if (!bestAny || info.y > bestAny.y) bestAny = info;
    }

    const chosen = bestCenter ?? bestAny;
    if (chosen) {
      return {
        kind: 'supported',
        anchor: new THREE.Vector3(playerCenter.x, chosen.y, playerCenter.z),
        normal: chosen.normal,
        supportColliderHandle: chosen.handle,
      };
    }

    return { kind: 'air', anchor: playerCenter.clone(), normal: UP.clone() };
  }

  private classifyEntitySlot(
    entity: SliceableEntity,
    pos: THREE.Vector3,
    quat: THREE.Quaternion,
    localShapes: LocalShapeEntry[],
    departingHandles: Set<number>
  ): SwapSlot {
    const lv = entity.body.linvel();
    if (Math.abs(lv.y) > 2.5) {
      return { kind: 'air', anchor: pos.clone(), normal: UP.clone() };
    }

    const dMin = computeBodyMinYOffset(localShapes, quat);
    const bottomY = pos.y + dMin;
    const spanX = Math.max(0.08, (entity.assembly.max.x - entity.assembly.min.x) * 0.35);
    const spanZ = Math.max(0.08, (entity.assembly.max.z - entity.assembly.min.z) * 0.35);

    const probes: [number, number][] = [
      [0, 0],
      [spanX, 0],
      [-spanX, 0],
      [0, spanZ],
      [0, -spanZ],
    ];
    const probeTopY = Math.max(pos.y, bottomY + 0.22);
    const maxRay = probeTopY - (bottomY - CONFIG.swap.supportProbeDown);

    let centerHit: { y: number; normal: THREE.Vector3; handle: number } | null = null;
    let bestAny: { y: number; normal: THREE.Vector3; handle: number } | null = null;

    for (let i = 0; i < probes.length; i++) {
      const [ox, oz] = probes[i];
      const hit = this.physics.world.castRayAndGetNormal(
        new RAPIER.Ray({ x: pos.x + ox, y: probeTopY, z: pos.z + oz }, DOWN),
        maxRay,
        true,
        RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
        undefined,
        undefined,
        undefined,
        (col) => {
          if (col.isSensor()) return false;
          const p = col.parent();
          return !p || !departingHandles.has(p.handle);
        }
      );
      if (!hit || hit.normal.y < CONFIG.swap.minPropSupportNormalY) continue;
      const surfY = probeTopY - hit.timeOfImpact;
      if (surfY < bottomY - CONFIG.swap.supportProbeDown || surfY > bottomY + 0.16) continue;
      if (isInWaterZone(pos.x + ox, pos.z + oz) && surfY < CONFIG.world.waterLevel + 0.02) {
        continue;
      }
      const info = {
        y: surfY,
        normal: new THREE.Vector3(hit.normal.x, hit.normal.y, hit.normal.z).normalize(),
        handle: hit.collider.handle,
      };
      if (i === 0) centerHit = info;
      if (!bestAny || info.y > bestAny.y) bestAny = info;
    }

    const chosen = centerHit ?? bestAny;
    if (chosen) {
      return {
        kind: 'supported',
        anchor: new THREE.Vector3(pos.x, chosen.y, pos.z),
        normal: chosen.normal,
        supportColliderHandle: chosen.handle,
      };
    }

    return { kind: 'air', anchor: pos.clone(), normal: UP.clone() };
  }

  private isEntityWithinWorldBounds(center: THREE.Vector3, bottom: THREE.Vector3): boolean {
    const limit = CONFIG.world.halfSize - CONFIG.swap.edgeInset;
    if (Math.abs(center.x) > limit || Math.abs(center.z) > limit) return false;
    const terrainY = getTerrainHeight(center.x, center.z);
    if (bottom.y < terrainY - 0.04) return false;
    if (center.y > terrainY + CONFIG.swap.altitudeLimit) return false;
    if (isInWaterZone(center.x, center.z) && bottom.y < CONFIG.world.waterLevel - 0.12) {
      return false;
    }
    return true;
  }

  private testShapesAgainstEnvironment(
    shapes: ShapeWorldPose[],
    departingHandles: Set<number>
  ): RAPIER.Collider | null {
    for (const s of shapes) {
      const hit = this.physics.world.intersectionWithShape(
        s.position,
        { x: s.quaternion.x, y: s.quaternion.y, z: s.quaternion.z, w: s.quaternion.w },
        s.shape,
        RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
        undefined,
        undefined,
        undefined,
        (col) => {
          if (col.isSensor()) return false;
          const p = col.parent();
          return !p || !departingHandles.has(p.handle);
        }
      );
      const blocked = hit ?? this.physics.solidVolumeAt(s.position);
      if (blocked) return blocked;
    }
    return null;
  }

  private castForwardCameraRay(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    maxDist: number,
    playerEye: THREE.Vector3,
    playerCollider: RAPIER.Collider,
    playerBody: RAPIER.RigidBody,
    heldBodyHandle?: number
  ): RAPIER.RayColliderIntersection | null {
    let startDist = 0;
    for (let step = 0; step < 3 && startDist < maxDist; step++) {
      const rayOrigin = {
        x: origin.x + dir.x * startDist,
        y: origin.y + dir.y * startDist,
        z: origin.z + dir.z * startDist,
      };
      const hit = this.physics.world.castRayAndGetNormal(
        new RAPIER.Ray(rayOrigin, dir),
        maxDist - startDist,
        true,
        RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
        undefined,
        undefined,
        undefined,
        (col) => {
          if (col.isSensor()) return false;
          if (col.handle === playerCollider.handle) return false;
          const p = col.parent();
          if (p && (p.handle === playerBody.handle || (heldBodyHandle !== undefined && p.handle === heldBodyHandle))) {
            return false;
          }
          return true;
        }
      );
      if (!hit) return null;

      const totalToi = startDist + hit.timeOfImpact;
      const hx = origin.x + dir.x * totalToi;
      const hy = origin.y + dir.y * totalToi;
      const hz = origin.z + dir.z * totalToi;
      const aheadOfEye =
        (hx - playerEye.x) * dir.x + (hy - playerEye.y) * dir.y + (hz - playerEye.z) * dir.z;
      if (aheadOfEye < -0.15) {
        startDist = totalToi + 0.05;
        continue;
      }
      hit.timeOfImpact = totalToi;
      return hit;
    }
    return null;
  }

  /**
   * Synchronously execute a validated two-endpoint SwapPlan with snapshot & rollback safety.
   */
  public commitPlan(
    plan: SwapPlan,
    settings: SwapSettings
  ): { ok: true; event: SwapCommitEvent } | { ok: false; reason: SwapFailureReason; label: string } {
    this.physics.refreshSceneQueries();

    // Fresh revalidation right at commit boundary
    const fresh = plan.isRemote
      ? this.planRemoteSwap(
          (plan.moveA.participant as { kind: 'entity'; ref: EntityRef }).ref,
          (plan.moveB.participant as { kind: 'entity'; ref: EntityRef }).ref,
          settings
        )
      : this.planSelfSwap(
          (plan.moveB.participant as { kind: 'entity'; ref: EntityRef }).ref,
          settings
        );

    if (!fresh.ok) {
      return { ok: false, reason: fresh.reason, label: fresh.label };
    }

    const vPlan = fresh.plan;
    const moves: SwapBodyMove[] = [vPlan.moveA, vPlan.moveB];

    // Snapshot pre-commit states for rollback
    const playerSnap = !vPlan.isRemote ? this.player.snapshotRelocationState() : null;
    const heldSnap = !vPlan.isRemote ? this.carry.snapshotHeldTransform() : null;
    const entitySnaps: {
      entity: SliceableEntity;
      pos: THREE.Vector3;
      quat: THREE.Quaternion;
      linvel: RAPIER.Vector;
      angvel: RAPIER.Vector;
      ccd: boolean;
    }[] = [];

    for (const m of moves) {
      if (m.participant.kind === 'entity') {
        const ent = this.physics.entities.get(m.participant.ref.id);
        if (!ent || ent.generation !== m.participant.ref.generation) {
          return { ok: false, reason: 'target_lost', label: 'Target no longer exists' };
        }
        const t = ent.body.translation();
        const r = ent.body.rotation();
        entitySnaps.push({
          entity: ent,
          pos: new THREE.Vector3(t.x, t.y, t.z),
          quat: new THREE.Quaternion(r.x, r.y, r.z, r.w),
          linvel: { ...ent.body.linvel() },
          angvel: { ...ent.body.angvel() },
          ccd: ent.body.isCcdEnabled(),
        });
      }
    }

    try {
      for (const m of moves) {
        if (m.participant.kind === 'entity') {
          const ent = this.physics.entities.get(m.participant.ref.id)!;
          ent.body.setTranslation(m.newPos, true);
          ent.body.setRotation(m.newQuat, true);
          ent.body.setLinvel(m.newLinvel, true);
          ent.body.setAngvel(m.newAngvel, true);
          if (m.newLinvel.length() > CONFIG.physics.ccdSpeedThreshold) {
            ent.body.enableCcd(true);
          }
          ent.body.wakeUp();
          ent.currPos.copy(m.newPos);
          ent.currQuat.copy(m.newQuat);
          this.physics.syncEntityInterpolation(ent);
        }
      }

      if (!vPlan.isRemote && vPlan.moveA.participant.kind === 'player') {
        const mPlayer = vPlan.moveA;
        const ok = this.relocation.commitPlayerDiscontinuity(mPlayer.newPos, {
          supported: mPlayer.destSlot.kind === 'supported',
          surfaceNormal: mPlayer.destSlot.normal,
          preserveMomentum: true,
          overrideVelocity: mPlayer.newLinvel,
        });
        if (!ok) {
          throw new Error('Failed to relocate player with held item');
        }
      }

      this.physics.refreshSceneQueries();
    } catch {
      // Synchronous rollback of every mutated entity & player
      for (const snap of entitySnaps) {
        try {
          snap.entity.body.setTranslation(snap.pos, true);
          snap.entity.body.setRotation(snap.quat, true);
          snap.entity.body.setLinvel(snap.linvel, true);
          snap.entity.body.setAngvel(snap.angvel, true);
          snap.entity.body.enableCcd(snap.ccd);
          snap.entity.currPos.copy(snap.pos);
          snap.entity.currQuat.copy(snap.quat);
          this.physics.syncEntityInterpolation(snap.entity);
        } catch {
          // Continue restoring remaining participants
        }
      }
      if (heldSnap) {
        this.carry.restoreHeldTransform(heldSnap);
      }
      if (playerSnap) {
        this.player.restoreRelocationState(playerSnap);
        this.player.syncCamera(0, 0, 1, 0);
      }
      this.physics.refreshSceneQueries();
      return { ok: false, reason: 'missing_body', label: 'Swap aborted' };
    }

    const entA =
      vPlan.moveA.participant.kind === 'entity'
        ? this.physics.entities.get(vPlan.moveA.participant.ref.id)
        : undefined;
    const entB =
      vPlan.moveB.participant.kind === 'entity'
        ? this.physics.entities.get(vPlan.moveB.participant.ref.id)
        : undefined;

    return {
      ok: true,
      event: {
        isRemote: vPlan.isRemote,
        momentumMode: vPlan.momentumMode,
        aLabel: vPlan.moveA.label,
        bLabel: vPlan.moveB.label,
        aOldPos: vPlan.moveA.oldPos.clone(),
        aNewPos: vPlan.moveA.newPos.clone(),
        aOldSlot: vPlan.moveA.sourceSlot,
        aNewSlot: vPlan.moveA.destSlot,
        aRadius: entA ? entA.assembly.boundingRadius : 0.72,
        bOldPos: vPlan.moveB.oldPos.clone(),
        bNewPos: vPlan.moveB.newPos.clone(),
        bOldSlot: vPlan.moveB.sourceSlot,
        bNewSlot: vPlan.moveB.destSlot,
        bRadius: entB ? entB.assembly.boundingRadius : 0.72,
        playerFacingYaw: this.player.getCharacterFacingYaw(),
        carriedEntityId: vPlan.moveA.heldMove?.entityId,
        aEntityId: entA?.id,
        bEntityId: entB?.id,
      },
    };
  }
}
