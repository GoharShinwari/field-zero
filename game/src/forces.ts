import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { EntityRef } from './lineage';
import { PhysicsRegistry, SliceableEntity } from './physics';

export type TargetRejectReason = 'none' | 'range' | 'blocked' | 'anchored' | 'too_heavy' | 'held' | 'ineligible';

export interface TargetAcquisitionResult {
  entity: SliceableEntity | null;
  ref: EntityRef | null;
  hitPoint: THREE.Vector3;
  hitNormal: THREE.Vector3;
  distance: number;
  eligible: boolean;
  reason: TargetRejectReason;
}

export interface SpatialCandidate {
  entity: SliceableEntity;
  ref: EntityRef;
  point: THREE.Vector3;
  delta: THREE.Vector3;
  distance: number;
  surfaceDistance: number;
  falloff: number;
}

export interface ForceIntent {
  source: string;
  target: EntityRef;
  acceleration?: THREE.Vector3;
  impulse?: THREE.Vector3;
  point?: THREE.Vector3;
  torque?: THREE.Vector3;
  maxDeltaV?: number;
  maxSpeed?: number;
}

export interface DamageIntent {
  source: string;
  target: EntityRef;
  eventId: string;
  point: THREE.Vector3;
  normal: THREE.Vector3;
  radius: number;
  amount: number;
  kind: 'impact' | 'heat' | 'pressure' | 'electric' | 'spatial';
}

const UP = new THREE.Vector3(0, 1, 0);
const FALLBACK_RADIAL = new THREE.Vector3(1, 0, 0);

export function radialFalloff(distance: number, radius: number): number {
  if (radius <= 1e-5) return 0;
  const t = THREE.MathUtils.clamp(distance / radius, 0, 1);
  return (1 - t) * (1 - t);
}

export function isEntityAnchored(physics: PhysicsRegistry, entity: SliceableEntity): boolean {
  if (entity.isFixed) return true;
  if (entity.supportNodeId && physics.isSupportNodeIntact(entity.supportNodeId)) return true;
  return false;
}

export function getEntityMass(entity: SliceableEntity): number {
  if (entity.isFixed || !entity.body.isDynamic()) return Infinity;
  return Math.max(0.05, entity.body.mass());
}

export function measureProjectedArea(entity: SliceableEntity, worldDir: THREE.Vector3): number {
  const localDir = worldDir.clone().applyQuaternion(entity.currQuat.clone().invert()).normalize();
  const size = entity.assembly.max.clone().sub(entity.assembly.min);
  const sx = Math.max(0.08, Math.abs(size.x));
  const sy = Math.max(0.08, Math.abs(size.y));
  const sz = Math.max(0.08, Math.abs(size.z));
  const areaX = sy * sz;
  const areaY = sx * sz;
  const areaZ = sx * sy;
  return Math.max(
    0.05,
    Math.abs(localDir.x) * areaX + Math.abs(localDir.y) * areaY + Math.abs(localDir.z) * areaZ
  );
}

export function hasLineOfSight(
  physics: PhysicsRegistry,
  from: THREE.Vector3,
  to: THREE.Vector3,
  options?: {
    playerCollider?: RAPIER.Collider;
    playerBody?: RAPIER.RigidBody;
    targetEntityId?: number;
    staticOnly?: boolean;
  }
): boolean {
  const delta = new THREE.Vector3().subVectors(to, from);
  const dist = delta.length();
  if (dist <= 0.08) return true;
  const dir = delta.multiplyScalar(1 / dist);
  const hit = physics.world.castRay(
    new RAPIER.Ray(from, dir),
    Math.max(0.01, dist - 0.06),
    true,
    options?.staticOnly ? (RAPIER.QueryFilterFlags.EXCLUDE_SENSORS | RAPIER.QueryFilterFlags.ONLY_FIXED) : RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
    undefined,
    options?.playerCollider,
    options?.playerBody,
    (col) => {
      const ent = physics.getEntityByCollider(col);
      if (ent && options?.targetEntityId !== undefined && ent.id === options.targetEntityId) return false;
      if (options?.staticOnly && ent && !ent.isFixed) return false;
      return true;
    }
  );
  return hit === null;
}

export function sweepRayFirstSolid(
  physics: PhysicsRegistry,
  origin: THREE.Vector3,
  dir: THREE.Vector3,
  maxDistance: number,
  excludeCollider?: RAPIER.Collider,
  excludeBody?: RAPIER.RigidBody,
  excludeEntityIds?: Set<number>
): {
  collider: RAPIER.Collider;
  entity: SliceableEntity | null;
  point: THREE.Vector3;
  normal: THREE.Vector3;
  distance: number;
  isTerrain: boolean;
} | null {
  const hit = physics.world.castRayAndGetNormal(
    new RAPIER.Ray(origin, dir),
    maxDistance,
    true,
    RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
    undefined,
    excludeCollider,
    excludeBody,
    (col) => {
      if (!excludeEntityIds || excludeEntityIds.size === 0) return true;
      const ent = physics.getEntityByCollider(col);
      return !ent || !excludeEntityIds.has(ent.id);
    }
  );
  if (!hit) return null;
  const dist = hit.timeOfImpact;
  return {
    collider: hit.collider,
    entity: physics.getEntityByCollider(hit.collider) ?? null,
    point: origin.clone().addScaledVector(dir, dist),
    normal: new THREE.Vector3(hit.normal.x, hit.normal.y, hit.normal.z).normalize(),
    distance: dist,
    isTerrain: physics.isTerrain(hit.collider),
  };
}

export function acquireEntityTarget(
  physics: PhysicsRegistry,
  params: {
    camOrigin: THREE.Vector3;
    camDir: THREE.Vector3;
    eyePos: THREE.Vector3;
    playerCollider?: RAPIER.Collider;
    playerBody?: RAPIER.RigidBody;
    maxRange: number;
    assistDeg?: number;
    maxMass?: number;
    requireDynamic?: boolean;
    excludeEntityIds?: Set<number>;
    checkLos?: boolean;
    allowEarthSource?: boolean;
  }
): TargetAcquisitionResult {
  const requireDynamic = params.requireDynamic ?? true;
  const checkLos = params.checkLos ?? true;
  const maxMass = params.maxMass ?? Infinity;
  const camToEye = params.camOrigin.distanceTo(params.eyePos);
  const rayRange = params.maxRange + camToEye + 2;

  const hit = physics.world.castRayAndGetNormal(
    new RAPIER.Ray(params.camOrigin, params.camDir),
    rayRange,
    true,
    RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
    undefined,
    params.playerCollider,
    params.playerBody
  );

  const emptyResult: TargetAcquisitionResult = {
    entity: null,
    ref: null,
    hitPoint: params.camOrigin.clone().addScaledVector(params.camDir, params.maxRange),
    hitNormal: params.camDir.clone().negate(),
    distance: params.maxRange,
    eligible: false,
    reason: 'none',
  };

  const evaluateEntity = (
    ent: SliceableEntity,
    hitPoint: THREE.Vector3,
    hitNormal: THREE.Vector3
  ): TargetAcquisitionResult => {
    const distFromEye = params.eyePos.distanceTo(hitPoint);
    if (distFromEye > params.maxRange) {
      return {
        entity: ent,
        ref: physics.getEntityRef(ent),
        hitPoint,
        hitNormal,
        distance: distFromEye,
        eligible: false,
        reason: 'range',
      };
    }
    if (physics.getHeldEntityId() === ent.id || params.excludeEntityIds?.has(ent.id)) {
      return {
        entity: ent,
        ref: physics.getEntityRef(ent),
        hitPoint,
        hitNormal,
        distance: distFromEye,
        eligible: false,
        reason: 'held',
      };
    }
    if (requireDynamic && isEntityAnchored(physics, ent)) {
      const earthOk = params.allowEarthSource && ent.environmentMaterial?.earthSource;
      if (!earthOk) {
        return {
          entity: ent,
          ref: physics.getEntityRef(ent),
          hitPoint,
          hitNormal,
          distance: distFromEye,
          eligible: false,
          reason: 'anchored',
        };
      }
    }
    if (requireDynamic && getEntityMass(ent) > maxMass) {
      return {
        entity: ent,
        ref: physics.getEntityRef(ent),
        hitPoint,
        hitNormal,
        distance: distFromEye,
        eligible: false,
        reason: 'too_heavy',
      };
    }
    if (
      checkLos &&
      !hasLineOfSight(physics, params.eyePos, hitPoint, {
        playerCollider: params.playerCollider,
        playerBody: params.playerBody,
        targetEntityId: ent.id,
      })
    ) {
      return {
        entity: ent,
        ref: physics.getEntityRef(ent),
        hitPoint,
        hitNormal,
        distance: distFromEye,
        eligible: false,
        reason: 'blocked',
      };
    }
    return {
      entity: ent,
      ref: physics.getEntityRef(ent),
      hitPoint,
      hitNormal,
      distance: distFromEye,
      eligible: true,
      reason: 'none',
    };
  };

  if (hit) {
    const hitPoint = params.camOrigin.clone().addScaledVector(params.camDir, hit.timeOfImpact);
    const hitNormal = new THREE.Vector3(hit.normal.x, hit.normal.y, hit.normal.z).normalize();
    const ent = physics.getEntityByCollider(hit.collider);
    if (ent) {
      return evaluateEntity(ent, hitPoint, hitNormal);
    }
    emptyResult.hitPoint.copy(hitPoint);
    emptyResult.hitNormal.copy(hitNormal);
    emptyResult.distance = params.eyePos.distanceTo(hitPoint);
    if (emptyResult.distance <= params.maxRange && hit.timeOfImpact > 0.1) {
      emptyResult.reason = 'ineligible';
    }
  }

  // Bounded angular assist when crosshair passes near a small dynamic prop without hitting opaque wall first
  const assistRad = THREE.MathUtils.degToRad(params.assistDeg ?? 0);
  if (assistRad > 0.001) {
    const cosLimit = Math.cos(assistRad);
    const maxHitDist = hit ? params.eyePos.distanceTo(emptyResult.hitPoint) + 0.5 : params.maxRange;
    let bestScore = Infinity;
    let bestCandidate: SliceableEntity | null = null;
    const toEnt = new THREE.Vector3();

    for (const ent of physics.entities.values()) {
      if (requireDynamic && isEntityAnchored(physics, ent)) continue;
      if (physics.getHeldEntityId() === ent.id || params.excludeEntityIds?.has(ent.id)) continue;
      if (requireDynamic && getEntityMass(ent) > maxMass) continue;
      const distEye = params.eyePos.distanceTo(ent.currPos);
      if (distEye > params.maxRange || distEye > maxHitDist || distEye < 0.6) continue;

      toEnt.subVectors(ent.currPos, params.camOrigin);
      const camDist = toEnt.length();
      if (camDist < 0.2) continue;
      const cosAng = toEnt.dot(params.camDir) / camDist;
      const radPadding = Math.atan2(ent.assembly.boundingRadius * 0.45, camDist);
      if (cosAng < Math.cos(assistRad + radPadding)) continue;
      if (cosAng < cosLimit - 0.04) continue;

      if (
        checkLos &&
        !hasLineOfSight(physics, params.eyePos, ent.currPos, {
          playerCollider: params.playerCollider,
          playerBody: params.playerBody,
          targetEntityId: ent.id,
        })
      ) {
        continue;
      }

      const anglePenalty = 1 - THREE.MathUtils.clamp(cosAng, -1, 1);
      const score = anglePenalty * 40 + distEye * 0.15;
      if (score < bestScore) {
        bestScore = score;
        bestCandidate = ent;
      }
    }

    if (bestCandidate) {
      return evaluateEntity(
        bestCandidate,
        bestCandidate.currPos.clone(),
        params.camDir.clone().negate()
      );
    }
  }

  return emptyResult;
}

export function querySphereCandidates(
  physics: PhysicsRegistry,
  center: THREE.Vector3,
  radius: number,
  options?: {
    requireDynamic?: boolean;
    excludeEntityIds?: Set<number>;
    excludeHeld?: boolean;
    occlusionOrigin?: THREE.Vector3;
    playerCollider?: RAPIER.Collider;
    playerBody?: RAPIER.RigidBody;
    maxCandidates?: number;
  }
): SpatialCandidate[] {
  const requireDynamic = options?.requireDynamic ?? true;
  const excludeHeld = options?.excludeHeld ?? true;
  const maxCandidates = options?.maxCandidates ?? 48;
  const seen = new Set<number>();
  const raw: SpatialCandidate[] = [];

  physics.world.intersectionsWithShape(
    center,
    { x: 0, y: 0, z: 0, w: 1 },
    new RAPIER.Ball(radius),
    (collider) => {
      const ent = physics.getEntityByCollider(collider);
      if (!ent || seen.has(ent.id)) return true;
      seen.add(ent.id);

      if (excludeHeld && physics.getHeldEntityId() === ent.id) return true;
      if (options?.excludeEntityIds?.has(ent.id)) return true;
      if (requireDynamic && isEntityAnchored(physics, ent)) return true;

      const delta = ent.currPos.clone().sub(center);
      const dist = delta.length();
      const surfaceDist = Math.max(0, dist - ent.assembly.boundingRadius * 0.55);
      if (surfaceDist > radius) return true;

      if (
        options?.occlusionOrigin &&
        !hasLineOfSight(physics, options.occlusionOrigin, ent.currPos, {
          playerCollider: options.playerCollider,
          playerBody: options.playerBody,
          targetEntityId: ent.id,
          staticOnly: true,
        })
      ) {
        return true;
      }

      raw.push({
        entity: ent,
        ref: physics.getEntityRef(ent),
        point: ent.currPos.clone(),
        delta,
        distance: dist,
        surfaceDistance: surfaceDist,
        falloff: radialFalloff(surfaceDist, radius),
      });
      return raw.length < maxCandidates * 2;
    },
    RAPIER.QueryFilterFlags.EXCLUDE_SENSORS
  );

  raw.sort((a, b) => a.surfaceDistance - b.surfaceDistance || a.entity.id - b.entity.id);
  if (raw.length > maxCandidates) raw.length = maxCandidates;
  return raw;
}

export function queryConeCandidates(
  physics: PhysicsRegistry,
  origin: THREE.Vector3,
  direction: THREE.Vector3,
  range: number,
  halfAngleRad: number,
  options?: {
    requireDynamic?: boolean;
    excludeEntityIds?: Set<number>;
    excludeHeld?: boolean;
    playerCollider?: RAPIER.Collider;
    playerBody?: RAPIER.RigidBody;
    maxCandidates?: number;
    checkOcclusion?: boolean;
  }
): SpatialCandidate[] {
  const dir = direction.clone().normalize();
  const cosHalf = Math.cos(halfAngleRad);
  const sphereRadius = Math.max(range * 0.65, range * Math.sin(halfAngleRad) + 2.5);
  const queryCenter = origin.clone().addScaledVector(dir, range * 0.5);
  const requireDynamic = options?.requireDynamic ?? true;
  const excludeHeld = options?.excludeHeld ?? true;
  const maxCandidates = options?.maxCandidates ?? 48;
  const checkOcclusion = options?.checkOcclusion ?? true;

  const seen = new Set<number>();
  const results: SpatialCandidate[] = [];

  physics.world.intersectionsWithShape(
    queryCenter,
    { x: 0, y: 0, z: 0, w: 1 },
    new RAPIER.Ball(sphereRadius),
    (collider) => {
      const ent = physics.getEntityByCollider(collider);
      if (!ent || seen.has(ent.id)) return true;
      seen.add(ent.id);

      if (excludeHeld && physics.getHeldEntityId() === ent.id) return true;
      if (options?.excludeEntityIds?.has(ent.id)) return true;
      if (requireDynamic && isEntityAnchored(physics, ent)) return true;

      const delta = ent.currPos.clone().sub(origin);
      const dist = delta.length();
      const surfaceDist = Math.max(0, dist - ent.assembly.boundingRadius * 0.55);
      if (surfaceDist > range) return true;

      if (dist > 0.35) {
        const forwardProj = delta.dot(dir);
        if (forwardProj < -ent.assembly.boundingRadius * 0.5) return true;
        const unit = delta.clone().divideScalar(dist);
        const radiusAngle = Math.atan2(ent.assembly.boundingRadius * 0.48, Math.max(0.5, dist));
        const minCos = Math.cos(Math.min(Math.PI * 0.49, halfAngleRad + radiusAngle));
        if (unit.dot(dir) < minCos && unit.dot(dir) < cosHalf) return true;
      }

      if (
        checkOcclusion &&
        !hasLineOfSight(physics, origin, ent.currPos, {
          playerCollider: options?.playerCollider,
          playerBody: options?.playerBody,
          targetEntityId: ent.id,
          staticOnly: true,
        })
      ) {
        return true;
      }

      results.push({
        entity: ent,
        ref: physics.getEntityRef(ent),
        point: ent.currPos.clone(),
        delta,
        distance: dist,
        surfaceDistance: surfaceDist,
        falloff: radialFalloff(surfaceDist, range),
      });
      return results.length < maxCandidates * 2;
    },
    RAPIER.QueryFilterFlags.EXCLUDE_SENSORS
  );

  results.sort((a, b) => a.surfaceDistance - b.surfaceDistance || a.entity.id - b.entity.id);
  if (results.length > maxCandidates) results.length = maxCandidates;
  return results;
}

export function queryCapsuleCandidates(
  physics: PhysicsRegistry,
  start: THREE.Vector3,
  end: THREE.Vector3,
  radius: number,
  options?: {
    requireDynamic?: boolean;
    excludeEntityIds?: Set<number>;
    excludeHeld?: boolean;
    maxCandidates?: number;
  }
): SpatialCandidate[] {
  const seg = new THREE.Vector3().subVectors(end, start);
  const len = seg.length();
  const mid = start.clone().addScaledVector(seg, 0.5);
  const queryRadius = len * 0.5 + radius + 1.5;
  const requireDynamic = options?.requireDynamic ?? true;
  const excludeHeld = options?.excludeHeld ?? true;
  const maxCandidates = options?.maxCandidates ?? 32;

  const seen = new Set<number>();
  const results: SpatialCandidate[] = [];
  const segDir = len > 1e-4 ? seg.clone().divideScalar(len) : new THREE.Vector3(0, 0, -1);

  physics.world.intersectionsWithShape(
    mid,
    { x: 0, y: 0, z: 0, w: 1 },
    new RAPIER.Ball(queryRadius),
    (collider) => {
      const ent = physics.getEntityByCollider(collider);
      if (!ent || seen.has(ent.id)) return true;
      seen.add(ent.id);
      if (excludeHeld && physics.getHeldEntityId() === ent.id) return true;
      if (options?.excludeEntityIds?.has(ent.id)) return true;
      if (requireDynamic && isEntityAnchored(physics, ent)) return true;

      const toEnt = ent.currPos.clone().sub(start);
      const t = len > 1e-4 ? THREE.MathUtils.clamp(toEnt.dot(segDir), 0, len) : 0;
      const closest = start.clone().addScaledVector(segDir, t);
      const dist = closest.distanceTo(ent.currPos);
      const surfaceDist = Math.max(0, dist - ent.assembly.boundingRadius * 0.55);
      if (surfaceDist > radius) return true;

      results.push({
        entity: ent,
        ref: physics.getEntityRef(ent),
        point: closest,
        delta: ent.currPos.clone().sub(closest),
        distance: start.distanceTo(ent.currPos),
        surfaceDistance: surfaceDist,
        falloff: radialFalloff(surfaceDist, radius),
      });
      return results.length < maxCandidates * 2;
    },
    RAPIER.QueryFilterFlags.EXCLUDE_SENSORS
  );

  results.sort((a, b) => a.distance - b.distance || a.entity.id - b.entity.id);
  if (results.length > maxCandidates) results.length = maxCandidates;
  return results;
}

export function applyBoundedImpulse(
  entity: SliceableEntity,
  impulse: THREE.Vector3,
  point?: THREE.Vector3,
  maxDeltaV = 45,
  maxSpeed = 52
): boolean {
  if (entity.isFixed || !entity.body.isDynamic()) return false;
  if (!Number.isFinite(impulse.x) || !Number.isFinite(impulse.y) || !Number.isFinite(impulse.z)) return false;

  const mass = getEntityMass(entity);
  const imp = impulse.clone();
  const maxImp = mass * maxDeltaV;
  if (imp.lengthSq() > maxImp * maxImp) {
    imp.setLength(maxImp);
  }
  if (imp.lengthSq() < 1e-7) return false;

  const cur = entity.body.linvel();
  const nextVx = cur.x + imp.x / mass;
  const nextVy = cur.y + imp.y / mass;
  const nextVz = cur.z + imp.z / mass;
  const nextSpeed = Math.hypot(nextVx, nextVy, nextVz);
  if (nextSpeed > maxSpeed) {
    const scale = maxSpeed / nextSpeed;
    imp.set(
      (nextVx * scale - cur.x) * mass,
      (nextVy * scale - cur.y) * mass,
      (nextVz * scale - cur.z) * mass
    );
  }

  const ccdSpeed = Math.max(15, entity.assembly.boundingRadius * 28);
  if (nextSpeed > ccdSpeed && entity.assembly.boundingRadius < 1.35) {
    entity.body.enableCcd(true);
  }

  if (point && Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z)) {
    entity.body.applyImpulseAtPoint(imp, point, true);
  } else {
    entity.body.applyImpulse(imp, true);
  }
  return true;
}

export function applyContinuousAccel(
  entity: SliceableEntity,
  accel: THREE.Vector3,
  dt: number,
  point?: THREE.Vector3,
  maxAccel = 85,
  maxSpeed = 48
): boolean {
  if (entity.isFixed || !entity.body.isDynamic() || dt <= 0) return false;
  if (!Number.isFinite(accel.x) || !Number.isFinite(accel.y) || !Number.isFinite(accel.z)) return false;

  const bounded = accel.clone().clampLength(0, maxAccel);
  const mass = getEntityMass(entity);
  const impulse = bounded.multiplyScalar(mass * dt);
  return applyBoundedImpulse(entity, impulse, point, maxAccel * dt, maxSpeed);
}

export function computeVortexAcceleration(
  bodyPos: THREE.Vector3,
  center: THREE.Vector3,
  radius: number,
  height: number,
  swirlStrength: number,
  inwardStrength: number,
  liftStrength: number,
  out = new THREE.Vector3()
): THREE.Vector3 {
  const dy = bodyPos.y - center.y;
  if (dy < -1.0 || dy > height + 1.0) return out.set(0, 0, 0);

  const radial = new THREE.Vector3(bodyPos.x - center.x, 0, bodyPos.z - center.z);
  const r = radial.length();
  if (r >= radius) return out.set(0, 0, 0);

  const dir = r > 0.25 ? radial.divideScalar(r) : FALLBACK_RADIAL.clone();
  const tangent = new THREE.Vector3().crossVectors(UP, dir);
  if (tangent.lengthSq() < 1e-5) tangent.set(0, 0, 1);
  else tangent.normalize();

  const radialWeight = 1 - THREE.MathUtils.smoothstep(r, radius * 0.25, radius);
  const heightNorm = THREE.MathUtils.clamp(dy / Math.max(1, height), 0, 1);
  const heightWeight = 1 - THREE.MathUtils.smoothstep(heightNorm, 0.55, 1.0);
  const w = radialWeight * heightWeight;

  const coreScale = THREE.MathUtils.clamp(r / Math.max(0.65, radius * 0.22), 0.2, 1.0);
  const floorLiftScale = bodyPos.y < center.y + 0.45 ? 1.15 : 1.0;

  return out
    .copy(tangent).multiplyScalar(swirlStrength * coreScale)
    .addScaledVector(dir, -inwardStrength * (r > 0.9 ? 1 : 0.1))
    .addScaledVector(UP, liftStrength * floorLiftScale)
    .multiplyScalar(w);
}
