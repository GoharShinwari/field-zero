import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { CONFIG } from './config';
import { planContactMove, type ContactRules, type PassengerMove } from './contactRelocation';
import { PhysicalCarrySystem } from './physicalCarry';
import { PhysicsRegistry } from './physics';
import { PlayerController } from './player';
import { getTerrainHeight, isInWaterZone } from './terrain';

export type RelocationMode = 'surface' | 'air';

export type InvalidReason =
  | 'no_surface'
  | 'blocked_los'
  | 'out_of_range'
  | 'too_steep'
  | 'insufficient_support'
  | 'occupied'
  | 'held_blocked'
  | 'passenger_blocked'
  | 'carry_disabled'
  | 'outside_world'
  | 'cooldown'
  | 'too_close'
  | 'stale_target'
  | 'missing_body';

export interface RelocationIntent {
  mode: RelocationMode;
  aimOrigin: THREE.Vector3;
  aimDir: THREE.Vector3;
  airDistance: number;
  maxRange: number;
  ledgeAssist: boolean;
  carryEnabled: boolean;
  contact?: ContactRules;
  epoch: number;
}

export interface ResolvedDestination {
  mode: RelocationMode;
  center: THREE.Vector3;
  feet: THREE.Vector3;
  surfaceNormal: THREE.Vector3;
  distance: number;
  supported: boolean;
  ledgeAssisted: boolean;
  supportColliderHandle?: number;
  supportEntityId?: number;
  supportEntityGen?: number;
  supportLocalPoint?: THREE.Vector3;
  surfaceLabel: string;
  worldGeneration: number;
  carryPose?: {
    position: THREE.Vector3;
    quaternion: THREE.Quaternion;
  };
}

export type RelocationResolution =
  | { ok: true; destination: ResolvedDestination }
  | {
      ok: false;
      reason: InvalidReason;
      label: string;
      candidate?: THREE.Vector3;
      distance?: number;
    };

export interface RelocationCommitResult {
  ok: boolean;
  reason?: InvalidReason;
  label?: string;
  originCenter?: THREE.Vector3;
  originFeet?: THREE.Vector3;
  originGrounded?: boolean;
  destination?: ResolvedDestination;
  carriedEntityId?: number;
  passengerMove?: Pick<PassengerMove, 'position' | 'origin' | 'radius'>;
}

const UPRIGHT = { x: 0, y: 0, z: 0, w: 1 };
const UP = new THREE.Vector3(0, 1, 0);
const DOWN = { x: 0, y: -1, z: 0 };

const REASON_LABELS: Record<InvalidReason, string> = {
  no_surface: 'No surface',
  blocked_los: 'Blocked',
  out_of_range: 'Out of range',
  too_steep: 'Too steep',
  insufficient_support: 'Unstable ledge',
  occupied: 'No room',
  held_blocked: 'Held item blocked',
  passenger_blocked: 'Passenger blocked',
  carry_disabled: 'Drop item to blink',
  outside_world: 'Outside bounds',
  cooldown: 'Recharging',
  too_close: 'Too close',
  stale_target: 'Target moved',
  missing_body: 'Unavailable',
};

export class RelocationService {
  private readonly physics: PhysicsRegistry;
  private readonly player: PlayerController;
  private readonly carry: PhysicalCarrySystem;

  private readonly queryCapsule: RAPIER.Capsule;

  private readonly tmpA = new THREE.Vector3();
  private readonly tmpB = new THREE.Vector3();
  private readonly tmpC = new THREE.Vector3();
  private readonly tmpD = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();

  constructor(
    physics: PhysicsRegistry,
    player: PlayerController,
    carry: PhysicalCarrySystem
  ) {
    this.physics = physics;
    this.player = player;
    this.carry = carry;
    const dims = player.getCapsuleDimensions();
    // Slightly inset bottom/top length while preserving full radius so ground seams never false-trigger.
    this.queryCapsule = new RAPIER.Capsule(
      Math.max(0.1, dims.halfHeight - 0.015),
      dims.radius
    );
  }

  public resolve(intent: RelocationIntent): RelocationResolution {
    const playerBody = this.player.getBody();
    const playerCollider = this.player.getCollider();
    if (!playerBody || !playerCollider) {
      return { ok: false, reason: 'missing_body', label: REASON_LABELS.missing_body };
    }

    const dir = this.tmpA.copy(intent.aimDir);
    if (dir.lengthSq() < 1e-8) {
      return { ok: false, reason: 'no_surface', label: REASON_LABELS.no_surface };
    }
    dir.normalize();

    const playerCenter = this.player.getCenterPos(new THREE.Vector3());
    const playerEye = this.player.getEyePosition(new THREE.Vector3());
    const held = this.carry.getHeldStateSnapshot();
    const heldBodyHandle = held?.entity.body.handle;

    const resolve = intent.mode === 'air' ? this.resolveAir : this.resolveSurface;
    const result = resolve.call(this, intent, dir, playerCenter, playerEye, playerCollider, playerBody, heldBodyHandle);
    if (intent.contact && result.ok) {
      const passenger = planContactMove(this.physics, this.player, intent.contact, result.destination, held ?? undefined);
      if ('error' in passenger) return { ok: false, reason: 'passenger_blocked', label: passenger.error,
        candidate: result.destination.feet, distance: result.destination.distance };
    }
    return result;
  }

  public revalidate(
    resolved: ResolvedDestination,
    intent: RelocationIntent
  ): RelocationResolution {
    this.physics.refreshSceneQueries();

    const playerBody = this.player.getBody();
    const playerCollider = this.player.getCollider();
    if (!playerBody || !playerCollider) {
      return { ok: false, reason: 'missing_body', label: REASON_LABELS.missing_body };
    }

    if (resolved.worldGeneration !== this.physics.worldGeneration) {
      return { ok: false, reason: 'stale_target', label: REASON_LABELS.stale_target };
    }

    const playerCenter = this.player.getCenterPos(new THREE.Vector3());
    const playerEye = this.player.getEyePosition(new THREE.Vector3());
    const held = this.carry.getHeldStateSnapshot();
    const heldBodyHandle = held?.entity.body.handle;

    const targetCenter = resolved.center.clone();
    const targetFeet = resolved.feet.clone();
    const surfaceNormal = resolved.surfaceNormal.clone();

    if (resolved.supportEntityId !== undefined) {
      if (!this.physics.isEntityValid(resolved.supportEntityId, resolved.supportEntityGen ?? -1)) {
        return { ok: false, reason: 'stale_target', label: 'Target destroyed' };
      }
      const ent = this.physics.entities.get(resolved.supportEntityId);
      if (ent && !ent.isFixed && resolved.supportLocalPoint) {
        const lv = ent.body.linvel();
        const av = ent.body.angvel();
        if (
          Math.hypot(lv.x, lv.y, lv.z) > CONFIG.teleport.maxDynamicSupportLinSpeed ||
          Math.hypot(av.x, av.y, av.z) > CONFIG.teleport.maxDynamicSupportAngSpeed
        ) {
          return { ok: false, reason: 'insufficient_support', label: REASON_LABELS.insufficient_support };
        }
        const trackedFeet = resolved.supportLocalPoint
          .clone()
          .applyQuaternion(ent.currQuat)
          .add(ent.currPos);
        const drift = trackedFeet.distanceTo(resolved.feet);
        if (drift > CONFIG.teleport.maxMovingTargetDrift) {
          return { ok: false, reason: 'stale_target', label: REASON_LABELS.stale_target };
        }
        const delta = trackedFeet.sub(resolved.feet);
        targetFeet.add(delta);
        targetCenter.add(delta);
      }
    }

    const dist = playerCenter.distanceTo(targetCenter);
    if (dist > intent.maxRange + 0.08) {
      return {
        ok: false,
        reason: 'out_of_range',
        label: REASON_LABELS.out_of_range,
        candidate: targetFeet,
        distance: dist,
      };
    }
    if (dist < CONFIG.teleport.minCastDistance) {
      return {
        ok: false,
        reason: 'too_close',
        label: REASON_LABELS.too_close,
        candidate: targetFeet,
        distance: dist,
      };
    }

    if (!this.isInsideWorldAndAboveGround(targetCenter, targetFeet, resolved.mode === 'air')) {
      return {
        ok: false,
        reason: 'outside_world',
        label: REASON_LABELS.outside_world,
        candidate: targetFeet,
        distance: dist,
      };
    }

    // Re-check player LOS from current eye pose matching resolveSurface / ledgeAssist rules
    const floorTarget = targetFeet.clone().addScaledVector(surfaceNormal, 0.08);
    const losSample = targetFeet.clone().addScaledVector(surfaceNormal, 0.12).add(new THREE.Vector3(0, 0.42, 0));
    const losOk = resolved.ledgeAssisted
      ? this.hasPlayerLos(playerEye, losSample, playerCollider, playerBody, heldBodyHandle, resolved.supportColliderHandle) ||
        this.hasPlayerLos(playerEye, targetCenter, playerCollider, playerBody, heldBodyHandle, resolved.supportColliderHandle)
      : resolved.supported
        ? this.hasPlayerLos(playerEye, floorTarget, playerCollider, playerBody, heldBodyHandle, resolved.supportColliderHandle) ||
          this.hasPlayerLos(playerEye, losSample, playerCollider, playerBody, heldBodyHandle, resolved.supportColliderHandle)
        : this.hasPlayerLos(playerEye, targetCenter, playerCollider, playerBody, heldBodyHandle, resolved.supportColliderHandle);
    if (!losOk) {
      return {
        ok: false,
        reason: 'blocked_los',
        label: REASON_LABELS.blocked_los,
        candidate: targetFeet,
        distance: dist,
      };
    }

    if (resolved.supported) {
      const supportCheck = this.verifyFootprintSupport(
        targetFeet,
        playerCollider,
        playerBody,
        heldBodyHandle
      );
      if (!supportCheck.ok) {
        return {
          ok: false,
          reason: 'insufficient_support',
          label: REASON_LABELS.insufficient_support,
          candidate: targetFeet,
          distance: dist,
        };
      }
    }

    if (this.testCapsuleOccupied(targetCenter, playerCollider, playerBody, heldBodyHandle)) {
      return {
        ok: false,
        reason: 'occupied',
        label: REASON_LABELS.occupied,
        candidate: targetFeet,
        distance: dist,
      };
    }

    let carryPose: ResolvedDestination['carryPose'];
    if (held) {
      if (!intent.carryEnabled) {
        return {
          ok: false,
          reason: 'carry_disabled',
          label: REASON_LABELS.carry_disabled,
          candidate: targetFeet,
          distance: dist,
        };
      }
      const playerDelta = this.tmpD.subVectors(targetCenter, playerCenter);
      if (this.carry.testHeldOverlapAtDelta(playerDelta, playerCollider, playerBody)) {
        return {
          ok: false,
          reason: 'held_blocked',
          label: REASON_LABELS.held_blocked,
          candidate: targetFeet,
          distance: dist,
        };
      }
      carryPose = {
        position: held.safePos.clone().add(playerDelta),
        quaternion: held.safeQuat.clone(),
      };
    }

    return {
      ok: true,
      destination: {
        ...resolved,
        center: targetCenter,
        feet: targetFeet,
        surfaceNormal,
        distance: dist,
        carryPose,
      },
    };
  }

  public commitPlayerDiscontinuity(
    destCenter: THREE.Vector3,
    options: {
      supported: boolean;
      surfaceNormal: THREE.Vector3;
      preserveMomentum: boolean;
      overrideVelocity?: THREE.Vector3;
    }
  ): boolean {
    const originCenter = this.player.getCenterPos(new THREE.Vector3());
    const playerDelta = destCenter.clone().sub(originCenter);
    const heldBefore = this.carry.getHeldStateSnapshot();

    if (heldBefore) {
      const moved = this.carry.teleportWithPlayer(playerDelta);
      if (!moved) return false;
    }

    this.player.teleportPose(destCenter, options);
    this.physics.refreshSceneQueries();
    this.player.syncCamera(0, 0, 1, 0);
    return true;
  }

  public getQueryCapsule(): RAPIER.Capsule {
    return this.queryCapsule;
  }

  public hasPlayerLineOfSight(
    from: THREE.Vector3,
    to: THREE.Vector3,
    allowTargetColliderHandle?: number,
    extraExcludeBodies?: ReadonlySet<number>,
    allowTargetBodyHandle?: number
  ): boolean {
    const playerBody = this.player.getBody();
    const playerCollider = this.player.getCollider();
    const heldBodyHandle = this.carry.getHeldEntity()?.body.handle;
    return this.hasPlayerLos(
      from,
      to,
      playerCollider,
      playerBody,
      heldBodyHandle,
      allowTargetColliderHandle,
      extraExcludeBodies,
      allowTargetBodyHandle
    );
  }

  public checkPlayerFootprintSupport(
    feet: THREE.Vector3,
    extraExcludeBodies?: ReadonlySet<number>,
    minDynamicMass = 0.65
  ): { ok: boolean; supportCollider?: RAPIER.Collider; supportY?: number; supportNormal?: THREE.Vector3 } {
    const playerBody = this.player.getBody();
    const playerCollider = this.player.getCollider();
    const heldBodyHandle = this.carry.getHeldEntity()?.body.handle;
    return this.verifyFootprintSupport(
      feet,
      playerCollider,
      playerBody,
      heldBodyHandle,
      extraExcludeBodies,
      minDynamicMass
    );
  }

  public testPlayerCapsuleOccupied(
    destCenter: THREE.Vector3,
    extraExcludeBodies?: ReadonlySet<number>
  ): boolean {
    const playerBody = this.player.getBody();
    const playerCollider = this.player.getCollider();
    const heldBodyHandle = this.carry.getHeldEntity()?.body.handle;
    return this.testCapsuleOccupied(
      destCenter,
      playerCollider,
      playerBody,
      heldBodyHandle,
      extraExcludeBodies
    );
  }

  public isPointInPlayableBounds(
    destCenter: THREE.Vector3,
    destFeet: THREE.Vector3,
    isAir: boolean
  ): boolean {
    return this.isInsideWorldAndAboveGround(destCenter, destFeet, isAir);
  }

  public commit(
    resolved: ResolvedDestination,
    intent: RelocationIntent,
    options: { preserveMomentum: boolean }
  ): RelocationCommitResult {
    const check = this.revalidate(resolved, intent);
    if (!check.ok) {
      return { ok: false, reason: check.reason, label: check.label };
    }

    const dest = check.destination;
    const originCenter = this.player.getCenterPos(new THREE.Vector3());
    const originFeet = this.player.getFeetPosition();
    const originGrounded = this.player.isGrounded();
    const heldBefore = this.carry.getHeldStateSnapshot();
    let passenger: PassengerMove | undefined;
    if (intent.contact) {
      const plan = planContactMove(this.physics, this.player, intent.contact, dest, heldBefore ?? undefined);
      if ('error' in plan) return { ok: false, reason: 'passenger_blocked', label: plan.error };
      passenger = plan.move;
      if (!passenger.apply(options.preserveMomentum)) {
        return { ok: false, reason: 'passenger_blocked', label: REASON_LABELS.passenger_blocked };
      }
    }

    const committed = this.commitPlayerDiscontinuity(dest.center, {
      supported: dest.supported,
      surfaceNormal: dest.surfaceNormal,
      preserveMomentum: options.preserveMomentum,
    });
    if (!committed) {
      passenger?.rollback();
      return { ok: false, reason: 'stale_target', label: REASON_LABELS.stale_target };
    }

    return {
      ok: true,
      originCenter,
      originFeet,
      originGrounded,
      destination: dest,
      carriedEntityId: heldBefore?.id,
      passengerMove: passenger,
    };
  }

  private resolveAir(
    intent: RelocationIntent,
    dir: THREE.Vector3,
    playerCenter: THREE.Vector3,
    playerEye: THREE.Vector3,
    playerCollider: RAPIER.Collider,
    playerBody: RAPIER.RigidBody,
    heldBodyHandle?: number
  ): RelocationResolution {
    const dims = this.player.getCapsuleDimensions();
    const eyeProjT = Math.max(0, this.tmpB.subVectors(playerEye, intent.aimOrigin).dot(dir));
    const desiredForward = Math.min(intent.airDistance, intent.maxRange);
    let targetT = eyeProjT + desiredForward;

    // Clamp ray distance to the Euclidean range sphere centered on the player capsule.
    const oc = this.tmpC.subVectors(intent.aimOrigin, playerCenter);
    const b = oc.dot(dir);
    const c = oc.lengthSq() - intent.maxRange * intent.maxRange;
    const disc = b * b - c;
    if (disc >= 0) {
      const maxSphereT = -b + Math.sqrt(disc);
      if (targetT > maxSphereT) {
        targetT = Math.max(eyeProjT + 0.4, maxSphereT - 0.02);
      }
    }

    const hit = this.castForwardScreenRay(
      intent.aimOrigin,
      dir,
      targetT,
      playerEye,
      playerCollider,
      playerBody,
      heldBodyHandle
    );

    if (hit) {
      const safeT = hit.timeOfImpact - (dims.radius + 0.25);
      if (safeT <= eyeProjT + 0.35) {
        const hitPt = intent.aimOrigin.clone().addScaledVector(dir, hit.timeOfImpact);
        return {
          ok: false,
          reason: 'blocked_los',
          label: REASON_LABELS.blocked_los,
          candidate: hitPt,
          distance: playerCenter.distanceTo(hitPt),
        };
      }
      targetT = safeT;
    }

    const destCenter = intent.aimOrigin.clone().addScaledVector(dir, targetT);
    const destFeet = new THREE.Vector3(
      destCenter.x,
      destCenter.y - dims.centerYFromFloor,
      destCenter.z
    );

    // Prevent submerging below water surface when aiming down at river/pond in Air mode.
    if (isInWaterZone(destFeet.x, destFeet.z) && destFeet.y < CONFIG.world.waterLevel + 0.08) {
      if (dir.y < -0.05) {
        const waterTargetY = CONFIG.world.waterLevel + 0.08 + dims.centerYFromFloor;
        const tWater = (waterTargetY - intent.aimOrigin.y) / dir.y;
        if (tWater > eyeProjT + 0.4 && tWater < targetT) {
          targetT = tWater;
          destCenter.copy(intent.aimOrigin).addScaledVector(dir, targetT);
          destFeet.set(destCenter.x, destCenter.y - dims.centerYFromFloor, destCenter.z);
        }
      }
    }

    // Keep above ground if grazing flat/sloped terrain
    const terrainY = getTerrainHeight(destCenter.x, destCenter.z);
    if (destFeet.y < terrainY + 0.04) {
      const lift = terrainY + 0.04 - destFeet.y;
      if (lift <= 0.6) {
        destFeet.y += lift;
        destCenter.y += lift;
      }
    }

    const dist = playerCenter.distanceTo(destCenter);
    if (dist < CONFIG.teleport.minCastDistance) {
      return {
        ok: false,
        reason: 'too_close',
        label: REASON_LABELS.too_close,
        candidate: destFeet,
        distance: dist,
      };
    }
    if (dist > intent.maxRange + 0.05) {
      return {
        ok: false,
        reason: 'out_of_range',
        label: REASON_LABELS.out_of_range,
        candidate: destFeet,
        distance: dist,
      };
    }
    if (!this.isInsideWorldAndAboveGround(destCenter, destFeet, true)) {
      return {
        ok: false,
        reason: 'outside_world',
        label: REASON_LABELS.outside_world,
        candidate: destFeet,
        distance: dist,
      };
    }

    if (!this.hasPlayerLos(playerEye, destCenter, playerCollider, playerBody, heldBodyHandle)) {
      return {
        ok: false,
        reason: 'blocked_los',
        label: REASON_LABELS.blocked_los,
        candidate: destFeet,
        distance: dist,
      };
    }

    if (this.testCapsuleOccupied(destCenter, playerCollider, playerBody, heldBodyHandle)) {
      return {
        ok: false,
        reason: 'occupied',
        label: REASON_LABELS.occupied,
        candidate: destFeet,
        distance: dist,
      };
    }

    const carryCheck = this.validateCarryAtDestination(
      intent,
      playerCenter,
      destCenter,
      destFeet,
      dist,
      playerCollider,
      playerBody
    );
    if (!carryCheck.ok) return carryCheck.failure;

    return {
      ok: true,
      destination: {
        mode: 'air',
        center: destCenter,
        feet: destFeet,
        surfaceNormal: UP.clone(),
        distance: dist,
        supported: false,
        ledgeAssisted: false,
        surfaceLabel: 'Airborne',
        worldGeneration: this.physics.worldGeneration,
        carryPose: carryCheck.carryPose,
      },
    };
  }

  private resolveSurface(
    intent: RelocationIntent,
    dir: THREE.Vector3,
    playerCenter: THREE.Vector3,
    playerEye: THREE.Vector3,
    playerCollider: RAPIER.Collider,
    playerBody: RAPIER.RigidBody,
    heldBodyHandle?: number
  ): RelocationResolution {
    const camToPlayer = intent.aimOrigin.distanceTo(playerCenter);
    const maxRayDist = camToPlayer + intent.maxRange + 25;

    const hit = this.castForwardScreenRay(
      intent.aimOrigin,
      dir,
      maxRayDist,
      playerEye,
      playerCollider,
      playerBody,
      heldBodyHandle
    );

    if (!hit) {
      return { ok: false, reason: 'no_surface', label: REASON_LABELS.no_surface };
    }

    const hitPoint = intent.aimOrigin.clone().addScaledVector(dir, hit.timeOfImpact);
    const hitNormal = new THREE.Vector3(hit.normal.x, hit.normal.y, hit.normal.z).normalize();
    const rawDist = playerCenter.distanceTo(hitPoint);

    // Water is never a standing floor.
    if (isInWaterZone(hitPoint.x, hitPoint.z) && hitPoint.y < CONFIG.world.waterLevel - 0.02) {
      return {
        ok: false,
        reason: 'no_surface',
        label: 'Water surface',
        candidate: hitPoint,
        distance: rawDist,
      };
    }

    // Verify player eye has genuine line of sight to the aimed point (prevents 3P wall peeking).
    if (!this.hasPlayerLos(playerEye, hitPoint, playerCollider, playerBody, heldBodyHandle, hit.collider.handle)) {
      return {
        ok: false,
        reason: 'blocked_los',
        label: REASON_LABELS.blocked_los,
        candidate: hitPoint,
        distance: rawDist,
      };
    }

    if (hitNormal.y >= CONFIG.teleport.minSupportNormalY) {
      return this.evaluateWalkableSurface(
        intent,
        hitPoint,
        hitNormal,
        hit.collider,
        false,
        playerCenter,
        playerEye,
        playerCollider,
        playerBody,
        heldBodyHandle
      );
    }

    if (!intent.ledgeAssist || hitNormal.y < -0.25) {
      return {
        ok: false,
        reason: 'too_steep',
        label: REASON_LABELS.too_steep,
        candidate: hitPoint,
        distance: rawDist,
      };
    }

    return this.evaluateLedgeAssist(
      intent,
      dir,
      hitPoint,
      hitNormal,
      playerCenter,
      playerEye,
      playerCollider,
      playerBody,
      heldBodyHandle
    );
  }

  private evaluateWalkableSurface(
    intent: RelocationIntent,
    hitPoint: THREE.Vector3,
    hitNormal: THREE.Vector3,
    hitCollider: RAPIER.Collider,
    ledgeAssisted: boolean,
    playerCenter: THREE.Vector3,
    playerEye: THREE.Vector3,
    playerCollider: RAPIER.Collider,
    playerBody: RAPIER.RigidBody,
    heldBodyHandle?: number
  ): RelocationResolution {
    const dims = this.player.getCapsuleDimensions();

    const tryOffset = (px: number, py: number, pz: number, normal: THREE.Vector3, col: RAPIER.Collider): RelocationResolution => {
      const destCenter = new THREE.Vector3(
        px + normal.x * (dims.radius + CONFIG.teleport.surfaceSeparation),
        py + normal.y * (dims.radius + CONFIG.teleport.surfaceSeparation) + dims.halfHeight,
        pz + normal.z * (dims.radius + CONFIG.teleport.surfaceSeparation)
      );
      const destFeet = new THREE.Vector3(
        destCenter.x,
        destCenter.y - dims.centerYFromFloor,
        destCenter.z
      );
      const dist = playerCenter.distanceTo(destCenter);

      if (dist > intent.maxRange) {
        return {
          ok: false,
          reason: 'out_of_range',
          label: REASON_LABELS.out_of_range,
          candidate: destFeet,
          distance: dist,
        };
      }
      if (dist < CONFIG.teleport.minCastDistance) {
        return {
          ok: false,
          reason: 'too_close',
          label: REASON_LABELS.too_close,
          candidate: destFeet,
          distance: dist,
        };
      }
      if (!this.isInsideWorldAndAboveGround(destCenter, destFeet, false)) {
        return {
          ok: false,
          reason: 'outside_world',
          label: REASON_LABELS.outside_world,
          candidate: destFeet,
          distance: dist,
        };
      }

      const losSample = new THREE.Vector3(destFeet.x, destFeet.y + 0.42, destFeet.z).addScaledVector(normal, 0.12);
      if (
        ledgeAssisted &&
        !this.hasPlayerLos(playerEye, losSample, playerCollider, playerBody, heldBodyHandle, col.handle) &&
        !this.hasPlayerLos(playerEye, destCenter, playerCollider, playerBody, heldBodyHandle, col.handle)
      ) {
        return {
          ok: false,
          reason: 'blocked_los',
          label: REASON_LABELS.blocked_los,
          candidate: destFeet,
          distance: dist,
        };
      }

      const support = this.verifyFootprintSupport(destFeet, playerCollider, playerBody, heldBodyHandle);
      if (!support.ok || !support.supportCollider) {
        return {
          ok: false,
          reason: 'insufficient_support',
          label: REASON_LABELS.insufficient_support,
          candidate: destFeet,
          distance: dist,
        };
      }

      if (this.testCapsuleOccupied(destCenter, playerCollider, playerBody, heldBodyHandle)) {
        return {
          ok: false,
          reason: 'occupied',
          label: REASON_LABELS.occupied,
          candidate: destFeet,
          distance: dist,
        };
      }

      const carryCheck = this.validateCarryAtDestination(
        intent,
        playerCenter,
        destCenter,
        destFeet,
        dist,
        playerCollider,
        playerBody
      );
      if (!carryCheck.ok) return carryCheck.failure;

      const ent = this.physics.getEntityByCollider(support.supportCollider);
      let supportLocalPoint: THREE.Vector3 | undefined;
      if (ent && !ent.isFixed) {
        supportLocalPoint = destFeet
          .clone()
          .sub(ent.currPos)
          .applyQuaternion(this.tmpQuat.copy(ent.currQuat).invert());
      }

      return {
        ok: true,
        destination: {
          mode: 'surface',
          center: destCenter,
          feet: destFeet,
          surfaceNormal: normal.clone(),
          distance: dist,
          supported: true,
          ledgeAssisted,
          supportColliderHandle: support.supportCollider.handle,
          supportEntityId: ent?.id,
          supportEntityGen: ent?.generation,
          supportLocalPoint,
          surfaceLabel: this.describeSurface(destFeet, support.supportCollider, ledgeAssisted),
          worldGeneration: this.physics.worldGeneration,
          carryPose: carryCheck.carryPose,
        },
      };
    };

    const primary = tryOffset(hitPoint.x, hitPoint.y, hitPoint.z, hitNormal, hitCollider);
    if (primary.ok) return primary;

    // Small bounded nudge on the SAME surface when aiming flush against a wall corner or baseboard.
    if (!ledgeAssisted && primary.reason === 'occupied') {
      const toPlayer = this.tmpB.subVectors(playerCenter, hitPoint).setY(0);
      if (toPlayer.lengthSq() > 1e-4) toPlayer.normalize();
      else toPlayer.set(0, 0, 1);
      const side = new THREE.Vector3(-toPlayer.z, 0, toPlayer.x);
      const nudgeDirs: [number, number][] = [
        [toPlayer.x, toPlayer.z],
        [side.x, side.z],
        [-side.x, -side.z],
        [-toPlayer.x, -toPlayer.z],
      ];
      for (const distNudge of [0.22, 0.38]) {
        for (const [nx, nz] of nudgeDirs) {
          const probeX = hitPoint.x + nx * distNudge;
          const probeZ = hitPoint.z + nz * distNudge;
          const downHit = this.physics.world.castRayAndGetNormal(
            new RAPIER.Ray({ x: probeX, y: hitPoint.y + 0.35, z: probeZ }, DOWN),
            0.75,
            true,
            RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
            undefined,
            undefined,
            undefined,
            (c) => this.isWorldQueryCollider(c, playerCollider, playerBody, heldBodyHandle)
          );
          if (!downHit || downHit.normal.y < CONFIG.teleport.minSupportNormalY) continue;
          const ny = hitPoint.y + 0.35 - downHit.timeOfImpact;
          if (Math.abs(ny - hitPoint.y) > 0.28) continue;
          const nVec = new THREE.Vector3(downHit.normal.x, downHit.normal.y, downHit.normal.z).normalize();
          const nudged = tryOffset(probeX, ny, probeZ, nVec, downHit.collider);
          if (nudged.ok) return nudged;
        }
      }
    }

    return primary;
  }

  private evaluateLedgeAssist(
    intent: RelocationIntent,
    aimDir: THREE.Vector3,
    hitPoint: THREE.Vector3,
    hitNormal: THREE.Vector3,
    playerCenter: THREE.Vector3,
    playerEye: THREE.Vector3,
    playerCollider: RAPIER.Collider,
    playerBody: RAPIER.RigidBody,
    heldBodyHandle?: number
  ): RelocationResolution {
    const horizInward = new THREE.Vector3(-hitNormal.x, 0, -hitNormal.z);
    if (horizInward.lengthSq() < 0.04) {
      horizInward.set(aimDir.x, 0, aimDir.z);
    }
    if (horizInward.lengthSq() < 1e-4) {
      return {
        ok: false,
        reason: 'too_steep',
        label: REASON_LABELS.too_steep,
        candidate: hitPoint,
        distance: playerCenter.distanceTo(hitPoint),
      };
    }
    horizInward.normalize();
    const side = new THREE.Vector3(-horizInward.z, 0, horizInward.x);

    const probeOffsets: [number, number][] = [];
    for (const r of CONFIG.teleport.ledgeSearchRadii) {
      probeOffsets.push([r, 0]);
    }
    probeOffsets.push([CONFIG.teleport.ledgeSearchRadii[0], 0.28]);
    probeOffsets.push([CONFIG.teleport.ledgeSearchRadii[0], -0.28]);
    probeOffsets.push([0.52, 0.28]);
    probeOffsets.push([0.52, -0.28]);

    let bestFailure: RelocationResolution | null = null;
    const castTopY = hitPoint.y + CONFIG.teleport.ledgeMaxStepUp + 0.1;
    const maxDrop = CONFIG.teleport.ledgeMaxStepUp + 0.3;

    for (const [fwd, lat] of probeOffsets) {
      const px = hitPoint.x + horizInward.x * fwd + side.x * lat;
      const pz = hitPoint.z + horizInward.z * fwd + side.z * lat;

      const downHit = this.physics.world.castRayAndGetNormal(
        new RAPIER.Ray({ x: px, y: castTopY, z: pz }, DOWN),
        maxDrop,
        true,
        RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
        undefined,
        undefined,
        undefined,
        (c) => this.isWorldQueryCollider(c, playerCollider, playerBody, heldBodyHandle)
      );
      if (!downHit || downHit.normal.y < CONFIG.teleport.minSupportNormalY) continue;

      const topY = castTopY - downHit.timeOfImpact;
      if (topY < hitPoint.y - 0.15 || topY > hitPoint.y + CONFIG.teleport.ledgeMaxStepUp) {
        continue;
      }

      // Ensure there is no solid wall dividing hitPoint's top rim from the probed perch.
      const rimCheckStart = new THREE.Vector3(
        hitPoint.x + hitNormal.x * 0.18,
        topY + 0.42,
        hitPoint.z + hitNormal.z * 0.18
      );
      const rimCheckEnd = new THREE.Vector3(px, topY + 0.42, pz);
      if (!this.hasPlayerLos(rimCheckStart, rimCheckEnd, playerCollider, playerBody, heldBodyHandle, downHit.collider.handle)) {
        continue;
      }

      const nVec = new THREE.Vector3(downHit.normal.x, downHit.normal.y, downHit.normal.z).normalize();
      const cand = this.evaluateWalkableSurface(
        intent,
        new THREE.Vector3(px, topY, pz),
        nVec,
        downHit.collider,
        true,
        playerCenter,
        playerEye,
        playerCollider,
        playerBody,
        heldBodyHandle
      );
      if (cand.ok) return cand;

      if (!bestFailure || cand.reason === 'occupied' || cand.reason === 'held_blocked') {
        bestFailure = cand;
      }
    }

    return (
      bestFailure ?? {
        ok: false,
        reason: 'too_steep',
        label: REASON_LABELS.too_steep,
        candidate: hitPoint,
        distance: playerCenter.distanceTo(hitPoint),
      }
    );
  }

  private validateCarryAtDestination(
    intent: RelocationIntent,
    playerCenter: THREE.Vector3,
    destCenter: THREE.Vector3,
    destFeet: THREE.Vector3,
    dist: number,
    playerCollider: RAPIER.Collider,
    playerBody: RAPIER.RigidBody
  ):
    | { ok: true; carryPose?: ResolvedDestination['carryPose'] }
    | { ok: false; failure: RelocationResolution } {
    const held = this.carry.getHeldStateSnapshot();
    if (!held) return { ok: true };

    if (!intent.carryEnabled) {
      return {
        ok: false,
        failure: {
          ok: false,
          reason: 'carry_disabled',
          label: REASON_LABELS.carry_disabled,
          candidate: destFeet,
          distance: dist,
        },
      };
    }

    const delta = this.tmpD.subVectors(destCenter, playerCenter);
    if (this.carry.testHeldOverlapAtDelta(delta, playerCollider, playerBody)) {
      return {
        ok: false,
        failure: {
          ok: false,
          reason: 'held_blocked',
          label: REASON_LABELS.held_blocked,
          candidate: destFeet,
          distance: dist,
        },
      };
    }

    return {
      ok: true,
      carryPose: {
        position: held.safePos.clone().add(delta),
        quaternion: held.safeQuat.clone(),
      },
    };
  }

  private castForwardScreenRay(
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
        (col) => this.isWorldQueryCollider(col, playerCollider, playerBody, heldBodyHandle)
      );
      if (!hit) return null;

      const totalToi = startDist + hit.timeOfImpact;
      const hx = origin.x + dir.x * totalToi;
      const hy = origin.y + dir.y * totalToi;
      const hz = origin.z + dir.z * totalToi;

      // In 3P, skip stray geometry behind the player's eye plane so camera doesn't aim backward.
      const aheadOfEye =
        (hx - playerEye.x) * dir.x + (hy - playerEye.y) * dir.y + (hz - playerEye.z) * dir.z;
      if (aheadOfEye < -0.15) {
        startDist = totalToi + 0.05;
        continue;
      }

      // Return normalized intersection with totalToi from original aimOrigin.
      hit.timeOfImpact = totalToi;
      return hit;
    }
    return null;
  }

  private hasPlayerLos(
    from: THREE.Vector3,
    to: THREE.Vector3,
    playerCollider: RAPIER.Collider,
    playerBody: RAPIER.RigidBody,
    heldBodyHandle?: number,
    allowTargetColliderHandle?: number,
    extraExcludeBodies?: ReadonlySet<number>,
    allowTargetBodyHandle?: number
  ): boolean {
    const diff = new THREE.Vector3().subVectors(to, from);
    const len = diff.length();
    if (len <= 0.12) return true;
    diff.divideScalar(len);

    const hit = this.physics.world.castRay(
      new RAPIER.Ray(from, diff),
      Math.max(0.04, len - 0.07),
      true,
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
      undefined,
      undefined,
      undefined,
      (col) => this.isWorldQueryCollider(col, playerCollider, playerBody, heldBodyHandle, extraExcludeBodies)
    );
    if (!hit) return true;
    if (allowTargetBodyHandle !== undefined && hit.collider.parent()?.handle === allowTargetBodyHandle) {
      return true;
    }
    if (
      allowTargetColliderHandle !== undefined &&
      hit.collider.handle === allowTargetColliderHandle &&
      hit.timeOfImpact >= len - 0.22
    ) {
      return true;
    }
    return false;
  }

  private verifyFootprintSupport(
    feet: THREE.Vector3,
    playerCollider: RAPIER.Collider,
    playerBody: RAPIER.RigidBody,
    heldBodyHandle?: number,
    extraExcludeBodies?: ReadonlySet<number>,
    minDynamicMass = 0.65
  ): { ok: boolean; supportCollider?: RAPIER.Collider; supportY?: number; supportNormal?: THREE.Vector3 } {
    const dims = this.player.getCapsuleDimensions();
    const r = dims.radius * 0.72;
    const offsets: [number, number][] = [
      [0, 0],
      [r, 0],
      [-r, 0],
      [0, r],
      [0, -r],
    ];

    let hits = 0;
    let centerHit: RAPIER.Collider | undefined;
    let centerSurfY = feet.y;
    let centerNormal: THREE.Vector3 | undefined;
    const probeY = feet.y + 0.24;

    for (let i = 0; i < offsets.length; i++) {
      const [ox, oz] = offsets[i];
      const h = this.physics.world.castRayAndGetNormal(
        new RAPIER.Ray({ x: feet.x + ox, y: probeY, z: feet.z + oz }, DOWN),
        0.5,
        true,
        RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
        undefined,
        undefined,
        undefined,
        (col) => this.isWorldQueryCollider(col, playerCollider, playerBody, heldBodyHandle, extraExcludeBodies)
      );
      if (!h) continue;
      const surfY = probeY - h.timeOfImpact;
      if (h.normal.y < CONFIG.teleport.minFootprintNormalY) continue;
      if (Math.abs(surfY - feet.y) > 0.24) continue;
      hits++;
      if (i === 0) {
        centerHit = h.collider;
        centerSurfY = surfY;
        centerNormal = new THREE.Vector3(h.normal.x, h.normal.y, h.normal.z).normalize();
      }
    }

    if (!centerHit || hits < CONFIG.teleport.minFootprintHits) {
      return { ok: false };
    }

    const parent = centerHit.parent();
    if (parent && !parent.isFixed()) {
      const lv = parent.linvel();
      const av = parent.angvel();
      if (
        Math.hypot(lv.x, lv.y, lv.z) > CONFIG.teleport.maxDynamicSupportLinSpeed ||
        Math.hypot(av.x, av.y, av.z) > CONFIG.teleport.maxDynamicSupportAngSpeed
      ) {
        return { ok: false };
      }
      const ent = this.physics.getEntityByCollider(centerHit);
      if (ent) {
        const sizeX = ent.assembly.max.x - ent.assembly.min.x;
        const sizeY = ent.assembly.max.y - ent.assembly.min.y;
        const sizeZ = ent.assembly.max.z - ent.assembly.min.z;
        const maxSpan = Math.max(sizeX, sizeZ);
        if (
          maxSpan < CONFIG.teleport.minDynamicSupportSize ||
          sizeY < 0.08 ||
          parent.mass() < minDynamicMass
        ) {
          return { ok: false };
        }
      }
    }

    return { ok: true, supportCollider: centerHit, supportY: centerSurfY, supportNormal: centerNormal };
  }

  private testCapsuleOccupied(
    destCenter: THREE.Vector3,
    playerCollider: RAPIER.Collider,
    playerBody: RAPIER.RigidBody,
    heldBodyHandle?: number,
    extraExcludeBodies?: ReadonlySet<number>
  ): boolean {
    const queryPos = { x: destCenter.x, y: destCenter.y + 0.015, z: destCenter.z };
    const hit = this.physics.world.intersectionWithShape(
      queryPos,
      UPRIGHT,
      this.queryCapsule,
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
      undefined,
      undefined,
      undefined,
      (col) => this.isWorldQueryCollider(col, playerCollider, playerBody, heldBodyHandle, extraExcludeBodies)
    );
    return hit !== null || this.physics.solidVolumeAt(queryPos) !== undefined;
  }

  private isWorldQueryCollider(
    col: RAPIER.Collider,
    playerCollider: RAPIER.Collider,
    playerBody: RAPIER.RigidBody,
    heldBodyHandle?: number,
    extraExcludeBodies?: ReadonlySet<number>
  ): boolean {
    if (col.isSensor()) return false;
    if (col.handle === playerCollider.handle) return false;
    const parent = col.parent();
    if (parent) {
      if (parent.handle === playerBody.handle) return false;
      if (heldBodyHandle !== undefined && parent.handle === heldBodyHandle) return false;
      if (extraExcludeBodies && extraExcludeBodies.has(parent.handle)) return false;
    }
    return true;
  }

  private isInsideWorldAndAboveGround(
    destCenter: THREE.Vector3,
    destFeet: THREE.Vector3,
    isAir: boolean
  ): boolean {
    const limit = CONFIG.world.halfSize - CONFIG.teleport.edgeInset;
    if (Math.abs(destCenter.x) > limit || Math.abs(destCenter.z) > limit) return false;
    const terrainY = getTerrainHeight(destCenter.x, destCenter.z);
    if (destFeet.y < terrainY - 0.05) return false;
    if (destCenter.y > terrainY + CONFIG.teleport.altitudeLimit) return false;
    if (isAir && isInWaterZone(destFeet.x, destFeet.z) && destFeet.y < CONFIG.world.waterLevel - 0.05) {
      return false;
    }
    if (!isAir && isInWaterZone(destFeet.x, destFeet.z) && destFeet.y < CONFIG.world.waterLevel + 0.02) {
      return false;
    }
    return true;
  }

  private describeSurface(
    feet: THREE.Vector3,
    supportCollider: RAPIER.Collider,
    ledgeAssisted: boolean
  ): string {
    if (ledgeAssisted) return 'Ledge';
    const terrainY = getTerrainHeight(feet.x, feet.z);
    const ent = this.physics.getEntityByCollider(supportCollider);
    if (ent) {
      if (ent.kind === 'wood' && feet.y > terrainY + 2.6) return 'Rooftop';
      if (!ent.isFixed) return ent.isFragment ? 'Debris' : 'Prop';
      if (feet.y > terrainY + 3.2) return 'High perch';
      if (feet.y > terrainY + 0.8) return 'Platform';
      return 'Structure';
    }
    if (Math.hypot(feet.x - 68, feet.z - 12) < 12 && feet.y > terrainY + 0.8) {
      return 'Bridge';
    }
    if (feet.y > terrainY + 1.0) return 'Floor';
    return 'Ground';
  }
}
