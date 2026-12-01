import { phaseBlocker, phaseEdge, phaseTerrainHeight, phaseUpright } from './phaseGeometry';
import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { CONFIG, PropMaterialKind, ViewMode } from './config';
import { VisualAssembly } from './meshSlicer';
import { PhysicsRegistry, SliceableEntity } from './physics';
import { CarryWeightClass } from './superSpeed';

export type CarryPhase = 'empty' | 'held' | 'charging_throw';
export type HoverStatus = 'none' | 'valid' | 'too_heavy' | 'too_large' | 'out_of_reach' | 'blocked';

export interface CarryHoverInfo {
  status: HoverStatus;
  entityId: number | null;
  label: string;
  weightClass: CarryWeightClass;
  distance: number;
}

export interface CarryHudSnapshot {
  phase: CarryPhase;
  hover: CarryHoverInfo;
  heldLabel: string;
  heldWeightClass: CarryWeightClass;
  heldMass: number;
  throwCharge: number;
  canPlace: boolean;
  blockedWarning: boolean;
}

interface SavedColliderState {
  collider: RAPIER.Collider;
  solverGroups: number;
  collisionGroups: number;
  localOffset: THREE.Vector3;
  localQuat: THREE.Quaternion;
  interiorPoint: THREE.Vector3;
}

interface HeldItemState {
  entity: SliceableEntity;
  id: number;
  generation: number;
  label: string;
  weightClass: CarryWeightClass;
  mass: number;
  halfExtents: THREE.Vector3;
  maxHalfExtent: number;
  gravityScale: number;
  ccdEnabled: boolean;
  colliderStates: SavedColliderState[];
  safePos: THREE.Vector3;
  safeQuat: THREE.Quaternion;
  heldRelQuat: THREE.Quaternion;
  manualRot: THREE.Quaternion;
  pendingRotYaw: number;
  pendingRotPitch: number;
  acquireElapsed: number;
  blockedWarning: boolean;
  blockingDelta: THREE.Vector3;
}

interface PlacementCandidate {
  valid: boolean;
  visible: boolean;
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  reason: string;
}

export interface CarryAudioEvent {
  kind: 'grab' | 'place' | 'drop' | 'throw' | 'blocked';
  material: PropMaterialKind;
  position: THREE.Vector3;
  strength: number;
}

const UP = new THREE.Vector3(0, 1, 0);

export function describeEntity(entity: SliceableEntity): string {
  if (entity.label) return entity.label;
  const mat = entity.kind === 'metal' ? 'Metal' : entity.kind === 'wood' ? 'Timber' : 'Stone';
  return entity.isFragment ? `${mat} fragment` : `${mat} prop`;
}

function classifyWeight(mass: number): CarryWeightClass {
  if (mass < CONFIG.carry.lightMassThreshold) return 'light';
  if (mass < CONFIG.carry.mediumMassThreshold) return 'medium';
  return 'heavy';
}

function buildAssemblyOutline(assembly: VisualAssembly, color: number, opacity: number): THREE.LineSegments {
  const positions: number[] = [];
  for (const comp of assembly.components) {
    if (comp.triCount === 0) continue;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(comp.positions, 3));
    const edges = new THREE.EdgesGeometry(g, 28);
    const arr = edges.getAttribute('position').array as Float32Array;
    for (let i = 0; i < arr.length; i++) {
      positions.push(arr[i]);
    }
    edges.dispose();
    g.dispose();
  }
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  const mat = new THREE.LineBasicMaterial({
    color,
    transparent: true,
    opacity,
    depthTest: true,
    depthWrite: false,
  });
  const lines = new THREE.LineSegments(merged, mat);
  lines.renderOrder = 3;
  return lines;
}

function computeLowestLocalY(assembly: VisualAssembly, quat: THREE.Quaternion): number {
  let minY = Infinity;
  const v = new THREE.Vector3();
  for (const comp of assembly.components) {
    const p = comp.positions;
    const step = p.length > 900 ? 9 : 3;
    for (let i = 0; i < p.length; i += step) {
      v.set(p[i], p[i + 1], p[i + 2]).applyQuaternion(quat);
      if (v.y < minY) minY = v.y;
    }
  }
  return Number.isFinite(minY) ? minY : assembly.min.y;
}

export class PhysicalCarrySystem {
  private physics: PhysicsRegistry;
  private scene: THREE.Scene;

  public phase: CarryPhase = 'empty';
  public throwChargeSec = 0;
  public readonly events: CarryAudioEvent[] = [];

  private spectral = false;
  private playerScale = 1.0;
  private scaleCarryStrength = false;
  public portalHostBypassPredicate?: (collider: RAPIER.Collider) => boolean;
  private held: HeldItemState | null = null;
  private hoverInfo: CarryHoverInfo = {
    status: 'none',
    entityId: null,
    label: '',
    weightClass: 'none',
    distance: 0,
  };
  private hoverEntity: SliceableEntity | null = null;
  private placement: PlacementCandidate = {
    valid: false,
    visible: false,
    position: new THREE.Vector3(),
    quaternion: new THREE.Quaternion(),
    reason: '',
  };

  private hoverOutline: THREE.LineSegments | null = null;
  private hoverOutlineKey = '';
  private placementGhost: THREE.LineSegments | null = null;

  private readonly tmpVecA = new THREE.Vector3();
  private readonly tmpVecB = new THREE.Vector3();
  private readonly tmpVecC = new THREE.Vector3();
  private readonly tmpQuatA = new THREE.Quaternion();
  private readonly tmpQuatB = new THREE.Quaternion();
  private readonly tmpEuler = new THREE.Euler();

  constructor(physics: PhysicsRegistry, scene: THREE.Scene) {
    this.physics = physics;
    this.scene = scene;
  }

  public isHolding(): boolean {
    return this.held !== null;
  }

  public getHeldEntity(): SliceableEntity | null {
    return this.held?.entity ?? null;
  }

  public getHeldWeightClass(): CarryWeightClass {
    return this.held?.weightClass ?? 'none';
  }

  public setSpectral(enabled: boolean): void {
    if (this.spectral === enabled) return;
    this.spectral = enabled;
    const held = this.held;
    if (!held || !this.physics.isEntityValid(held.id, held.generation)) return;
    this.teleportWithPlayer(new THREE.Vector3());
    for (const state of held.colliderStates) {
      state.collider.setCollisionGroups(enabled ? 0 : state.collisionGroups);
      this.physics.setPhaseParticipant(state.collider, enabled);
    }
  }

  public isSpectralPoseBlocked(
    playerCollider: RAPIER.Collider, playerBody: RAPIER.RigidBody, playerCenter: THREE.Vector3,
    delta = new THREE.Vector3(), placement?: Pick<PlacementCandidate, 'position' | 'quaternion'>,
    ignorePlayer = false
  ): boolean {
    const held = this.held;
    if (!held || !this.physics.isEntityValid(held.id, held.generation)) return false;
    const pos = placement?.position ?? held.safePos.clone().add(delta);
    const quat = placement?.quaternion ?? held.safeQuat;
    const bound = new THREE.Box3(held.entity.assembly.min, held.entity.assembly.max).clone().applyMatrix4(
      new THREE.Matrix4().compose(pos, quat, new THREE.Vector3(1, 1, 1))
    );
    if (Math.max(Math.abs(bound.min.x), Math.abs(bound.max.x), Math.abs(bound.min.z), Math.abs(bound.max.z)) > phaseEdge + 1) return true;
    for (const state of held.colliderStates) {
      const shape = state.collider.shape;
      const offset = state.localOffset.clone().applyQuaternion(quat).add(pos);
      const rotation = quat.clone().multiply(state.localQuat);
      if (phaseBlocker(this.physics, offset, rotation, shape, state.collisionGroups, held.entity.body, playerBody)) return true;
      const grip = ignorePlayer ? null : shape.contactShape(offset, rotation, playerCollider.shape, playerCenter, phaseUpright, 0);
      if (grip && grip.distance < -0.025) return true;

      // Ordinary contacts catch crossings of the terrain surface. An interior point
      // of each convex part also rejects shapes sitting entirely beneath that surface.
      const interior = state.interiorPoint.clone().applyQuaternion(rotation).add(offset);
      if (interior.y < phaseTerrainHeight(this.physics, interior.x, interior.z) - 0.02) return true;
    }
    return false;
  }

  public setPlayerScaleContext(scale: number, scaleStrength: boolean): void {
    this.playerScale = THREE.MathUtils.clamp(scale, 0.1, 8.0);
    this.scaleCarryStrength = scaleStrength;
  }

  public teleportToPose(pos: THREE.Vector3, quat: THREE.Quaternion, interpolate = false): boolean {
    if (!this.held) return false;
    const held = this.held;
    const entity = held.entity;
    if (!this.physics.isEntityValid(held.id, held.generation)) {
      this.clearHeldStateOnly();
      return false;
    }

    held.safePos.copy(pos);
    held.safeQuat.copy(quat);
    held.acquireElapsed = CONFIG.carry.acquireBlendSec;
    held.blockedWarning = false;
    held.blockingDelta.set(0, 0, 0);

    entity.prevPos.copy(interpolate ? entity.currPos : pos);
    entity.prevQuat.copy(interpolate ? entity.currQuat : quat);
    entity.currPos.copy(pos);
    entity.currQuat.copy(quat);

    entity.body.setTranslation(pos, true);
    entity.body.setNextKinematicTranslation(pos);
    entity.body.setRotation(quat, true);
    entity.body.setNextKinematicRotation(quat);
    entity.mesh.position.copy(pos);
    entity.mesh.quaternion.copy(quat);
    return true;
  }

  public getHeldStateSnapshot(): {
    entity: SliceableEntity;
    id: number;
    generation: number;
    safePos: THREE.Vector3;
    safeQuat: THREE.Quaternion;
    assembly: VisualAssembly;
  } | null {
    if (!this.held) return null;
    return {
      entity: this.held.entity,
      id: this.held.id,
      generation: this.held.generation,
      safePos: this.held.safePos.clone(),
      safeQuat: this.held.safeQuat.clone(),
      assembly: this.held.entity.assembly,
    };
  }

  public testHeldOverlapAtDelta(
    playerDelta: THREE.Vector3,
    playerCollider: RAPIER.Collider,
    playerBody: RAPIER.RigidBody
  ): boolean {
    if (!this.held) return false;
    if (!this.physics.isEntityValid(this.held.id, this.held.generation)) return true;
    const destPos = this.tmpVecA.copy(this.held.safePos).add(playerDelta);
    const limit = CONFIG.world.halfSize - 5;
    if (Math.abs(destPos.x) > limit || Math.abs(destPos.z) > limit) return true;
    return this.testEntityOverlapAt(
      this.held,
      destPos,
      this.held.safeQuat,
      playerCollider,
      playerBody,
      false
    );
  }

  public teleportWithPlayer(playerDelta: THREE.Vector3, interpolate = false): boolean {
    if (!this.held) return false;
    const held = this.held;
    const entity = held.entity;
    if (!this.physics.isEntityValid(held.id, held.generation)) {
      this.clearHeldStateOnly();
      return false;
    }

    held.safePos.add(playerDelta);
    held.acquireElapsed = CONFIG.carry.acquireBlendSec;
    held.blockedWarning = false;
    held.blockingDelta.set(0, 0, 0);

    entity.prevPos.copy(interpolate ? entity.currPos : held.safePos);
    entity.prevQuat.copy(interpolate ? entity.currQuat : held.safeQuat);
    entity.currPos.copy(held.safePos);
    entity.currQuat.copy(held.safeQuat);

    entity.body.setTranslation(held.safePos, true);
    entity.body.setNextKinematicTranslation(held.safePos);
    entity.body.setRotation(held.safeQuat, true);
    entity.body.setNextKinematicRotation(held.safeQuat);
    entity.mesh.position.copy(held.safePos);
    entity.mesh.quaternion.copy(held.safeQuat);
    return true;
  }

  public snapshotHeldTransform(): { safePos: THREE.Vector3; safeQuat: THREE.Quaternion } | null {
    if (!this.held) return null;
    return {
      safePos: this.held.safePos.clone(),
      safeQuat: this.held.safeQuat.clone(),
    };
  }

  public restoreHeldTransform(snap: { safePos: THREE.Vector3; safeQuat: THREE.Quaternion }): void {
    if (!this.held) return;
    const held = this.held;
    const entity = held.entity;
    held.safePos.copy(snap.safePos);
    held.safeQuat.copy(snap.safeQuat);
    entity.prevPos.copy(snap.safePos);
    entity.currPos.copy(snap.safePos);
    entity.prevQuat.copy(snap.safeQuat);
    entity.currQuat.copy(snap.safeQuat);
    entity.body.setTranslation(snap.safePos, true);
    entity.body.setNextKinematicTranslation(snap.safePos);
    entity.body.setRotation(snap.safeQuat, true);
    entity.body.setNextKinematicRotation(snap.safeQuat);
    entity.mesh.position.copy(snap.safePos);
    entity.mesh.quaternion.copy(snap.safeQuat);
  }

  public getHeldCenterWorld(out = new THREE.Vector3()): THREE.Vector3 | null {
    if (!this.held) return null;
    return out.copy(this.held.safePos);
  }

  public getCarryBlockNormal(out = new THREE.Vector3()): boolean {
    if (!this.held || !this.held.blockedWarning) return false;
    out.copy(this.held.blockingDelta);
    return out.lengthSq() > 1e-4;
  }

  public getThrowChargeFraction(): number {
    if (this.phase !== 'charging_throw') return 0;
    return THREE.MathUtils.clamp(this.throwChargeSec / CONFIG.carry.throwChargeMaxSec, 0, 1);
  }

  public getHudSnapshot(): CarryHudSnapshot {
    return {
      phase: this.phase,
      hover: { ...this.hoverInfo },
      heldLabel: this.held?.label ?? '',
      heldWeightClass: this.held?.weightClass ?? 'none',
      heldMass: this.held?.mass ?? 0,
      throwCharge: this.getThrowChargeFraction(),
      canPlace: this.placement.valid,
      blockedWarning: this.held?.blockedWarning ?? false,
    };
  }

  public handleEntityRemoved(entityId: number): void {
    if (this.held && this.held.id === entityId) {
      this.clearHeldStateOnly();
    }
    if (this.hoverEntity && this.hoverEntity.id === entityId) {
      this.hoverEntity = null;
      this.clearHoverOutline();
    }
  }

  public reset(worldWillRemoveItems = false): void {
    if (this.held) {
      if (!worldWillRemoveItems && this.physics.isEntityValid(this.held.id, this.held.generation)) {
        this.restoreDynamicState(this.held, new THREE.Vector3());
      }
      this.clearHeldStateOnly();
    }
    this.spectral = false;
    this.playerScale = 1.0;
    this.scaleCarryStrength = false;
    this.portalHostBypassPredicate = undefined;
    this.hoverEntity = null;
    this.hoverInfo = { status: 'none', entityId: null, label: '', weightClass: 'none', distance: 0 };
    this.clearHoverOutline();
    this.clearPlacementGhost();
    this.events.length = 0;
  }

  public cancelCharge(): void {
    if (this.phase === 'charging_throw') {
      this.phase = this.held ? 'held' : 'empty';
      this.throwChargeSec = 0;
    }
  }

  public releaseSafelyOnExit(playerHorizVel: THREE.Vector3, isSlowed: boolean): void {
    if (this.held) {
      this.tryDrop(playerHorizVel, isSlowed, true);
    }
    this.reset();
  }

  public rotateManual(yawRad: number, pitchRad: number): void {
    if (!this.held) return;
    this.held.pendingRotYaw = THREE.MathUtils.clamp(this.held.pendingRotYaw + yawRad, -0.35, 0.35);
    this.held.pendingRotPitch = THREE.MathUtils.clamp(this.held.pendingRotPitch + pitchRad, -0.35, 0.35);
  }

  public step(
    realDt: number,
    playerCurrPos: THREE.Vector3,
    playerFeetY: number,
    playerCollider: RAPIER.Collider,
    playerBody: RAPIER.RigidBody,
    yaw: number,
    pitch: number,
    viewMode: ViewMode,
    camPos: THREE.Vector3,
    camDir: THREE.Vector3,
    orbitDist: number,
    extendedReach: boolean,
    playerHorizSpeed = 0,
    isSlowed = false
  ): void {
    if (this.held) {
      if (!this.physics.isEntityValid(this.held.id, this.held.generation)) {
        this.clearHeldStateOnly();
        return;
      }
      this.clearHoverOutline();
      this.hoverInfo = { status: 'none', entityId: null, label: '', weightClass: 'none', distance: 0 };
      this.hoverEntity = null;

      if (this.phase === 'charging_throw') {
        this.throwChargeSec = Math.min(CONFIG.carry.throwChargeMaxSec, this.throwChargeSec + realDt);
      }

      this.advanceHeldTransform(
        realDt,
        playerCurrPos,
        playerFeetY,
        playerCollider,
        playerBody,
        yaw,
        pitch,
        viewMode
      );

      if (this.held) {
        this.updatePlacementPreview(
          playerCurrPos,
          playerFeetY,
          playerCollider,
          playerBody,
          camPos,
          camDir,
          orbitDist
        );
      }
      return;
    }

    this.clearPlacementGhost();
    this.placement.valid = false;
    this.placement.visible = false;
    this.updateTargetHover(
      playerCurrPos,
      playerFeetY,
      playerCollider,
      playerBody,
      camPos,
      camDir,
      orbitDist,
      extendedReach,
      playerHorizSpeed,
      isSlowed
    );
  }

  public syncVisuals(alpha: number): void {
    if (this.held && this.hoverOutline) {
      this.clearHoverOutline();
    }
    if (!this.held && this.hoverOutline && this.hoverEntity && this.hoverInfo.status === 'valid') {
      this.hoverOutline.visible = true;
      this.hoverOutline.position.copy(this.hoverEntity.mesh.position);
      this.hoverOutline.quaternion.copy(this.hoverEntity.mesh.quaternion);
    } else if (this.hoverOutline) {
      this.hoverOutline.visible = false;
    }

    if (this.held && this.placementGhost) {
      this.placementGhost.visible = this.placement.visible && this.phase === 'held';
      if (this.placementGhost.visible) {
        this.placementGhost.position.copy(this.placement.position);
        this.placementGhost.quaternion.copy(this.placement.quaternion);
        const mat = this.placementGhost.material as THREE.LineBasicMaterial;
        mat.color.setHex(this.placement.valid ? 0x79dce6 : 0xe5a276);
        mat.opacity = this.placement.valid ? 0.85 : 0.45;
      }
    }

    if (this.held) {
      const ent = this.held.entity;
      ent.mesh.position.lerpVectors(ent.prevPos, ent.currPos, alpha);
      ent.mesh.quaternion.slerpQuaternions(ent.prevQuat, ent.currQuat, alpha);
    }
  }

  public tryGrab(
    playerCurrPos: THREE.Vector3,
    playerFeetY: number,
    playerCollider: RAPIER.Collider,
    playerBody: RAPIER.RigidBody,
    yaw: number,
    pitch: number,
    viewMode: ViewMode
  ): boolean {
    if (this.held) return false;
    const entity = this.hoverEntity;
    if (!entity || this.hoverInfo.status !== 'valid') {
      if (this.hoverInfo.status !== 'none') {
        this.events.push({
          kind: 'blocked',
          material: entity?.kind ?? 'concrete',
          position: entity?.currPos.clone() ?? playerCurrPos.clone(),
          strength: 0.4,
        });
      }
      return false;
    }
    if (!this.physics.isEntityValid(entity.id, entity.generation)) {
      return false;
    }
    if (entity.isFixed || entity.temporallyFrozen || entity.colliders.length === 0) return false;

    const body = entity.body;
    const mass = body.mass();
    const size = this.tmpVecA.subVectors(entity.assembly.max, entity.assembly.min);
    const halfExtents = size.clone().multiplyScalar(0.5);
    const maxHalfExtent = Math.max(halfExtents.x, halfExtents.y, halfExtents.z);

    const bodyPos = body.translation();
    const r = body.rotation();
    const bodyQuat = this.tmpQuatA.set(r.x, r.y, r.z, r.w);
    const invBodyQuat = this.tmpQuatB.copy(bodyQuat).invert();

    const colliderStates: SavedColliderState[] = [];
    for (const col of entity.colliders) {
      const cPos = col.translation();
      const cRot = col.rotation();
      const localOffset = new THREE.Vector3(cPos.x - bodyPos.x, cPos.y - bodyPos.y, cPos.z - bodyPos.z)
        .applyQuaternion(invBodyQuat);
      const localQuat = new THREE.Quaternion(cRot.x, cRot.y, cRot.z, cRot.w).premultiply(invBodyQuat);
      const interiorPoint = new THREE.Vector3();
      if (col.shape instanceof RAPIER.ConvexPolyhedron) {
        const vertices = col.shape.vertices;
        for (let i = 0; i < vertices.length; i += 3) {
          interiorPoint.x += vertices[i];
          interiorPoint.y += vertices[i + 1];
          interiorPoint.z += vertices[i + 2];
        }
        if (vertices.length) interiorPoint.multiplyScalar(3 / vertices.length);
      }
      colliderStates.push({
        collider: col,
        solverGroups: col.solverGroups(),
        collisionGroups: col.collisionGroups(),
        localOffset,
        localQuat,
        interiorPoint,
      });
    }

    const gravityScale = body.gravityScale();
    const ccdEnabled = body.isCcdEnabled();

    // Switch to query-controlled kinematic ownership and absorb prior falling/flying momentum.
    body.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true);
    body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    body.setGravityScale(0, true);
    body.enableCcd(false);
    for (const state of colliderStates) {
      state.collider.setSolverGroups(0);
      if (this.spectral) {
        state.collider.setCollisionGroups(0);
        this.physics.setPhaseParticipant(state.collider, true);
      }
    }
    this.physics.world.propagateModifiedBodyPositionsToColliders();
    this.physics.world.updateSceneQueries();

    const playerYawQuat = new THREE.Quaternion().setFromAxisAngle(UP, yaw);
    const heldRelQuat = bodyQuat.clone().premultiply(playerYawQuat.clone().invert()).normalize();

    const safePos = new THREE.Vector3(bodyPos.x, bodyPos.y, bodyPos.z);
    const safeQuat = bodyQuat.clone();

    this.held = {
      entity,
      id: entity.id,
      generation: entity.generation,
      label: describeEntity(entity),
      weightClass: classifyWeight(mass),
      mass,
      halfExtents,
      maxHalfExtent,
      gravityScale,
      ccdEnabled,
      colliderStates,
      safePos,
      safeQuat,
      heldRelQuat,
      manualRot: new THREE.Quaternion(),
      pendingRotYaw: 0,
      pendingRotPitch: 0,
      acquireElapsed: 0,
      blockedWarning: false,
      blockingDelta: new THREE.Vector3(),
    };
    this.phase = 'held';
    this.throwChargeSec = 0;
    this.physics.setHeldEntityId(entity.id);

    entity.currPos.copy(safePos);
    entity.currQuat.copy(safeQuat);
    this.physics.syncEntityInterpolation(entity);

    this.clearHoverOutline();
    this.clearPlacementGhost();
    this.placementGhost = buildAssemblyOutline(entity.assembly, 0x79dce6, 0.8);
    this.placementGhost.visible = false;
    this.scene.add(this.placementGhost);

    // Run an immediate tiny acquisition check to verify first step is safe.
    this.advanceHeldTransform(
      0.016,
      playerCurrPos,
      playerFeetY,
      playerCollider,
      playerBody,
      yaw,
      pitch,
      viewMode
    );

    this.events.push({
      kind: 'grab',
      material: entity.kind,
      position: safePos.clone(),
      strength: THREE.MathUtils.clamp(0.35 + mass * 0.14, 0.35, 1),
    });
    return true;
  }

  public tryPlace(
    playerCollider: RAPIER.Collider,
    playerBody: RAPIER.RigidBody
  ): boolean {
    if (!this.held || !this.placement.valid) {
      if (this.held) {
        this.events.push({
          kind: 'blocked',
          material: this.held.entity.kind,
          position: this.held.safePos.clone(),
          strength: 0.4,
        });
      }
      return false;
    }

    const held = this.held;
    const entity = held.entity;
    if (!this.physics.isEntityValid(held.id, held.generation)) {
      this.clearHeldStateOnly();
      return false;
    }

    if (this.spectral && this.isSpectralPoseBlocked(playerCollider, playerBody,
      new THREE.Vector3().copy(playerBody.translation()), undefined, this.placement)) return false;

    // Verify no overlap with obstacles or player at final pose
    if (this.testEntityOverlapAt(held, this.placement.position, this.placement.quaternion, playerCollider, playerBody, true)) {
      return false;
    }

    entity.body.setTranslation(this.placement.position, true);
    entity.body.setRotation(this.placement.quaternion, true);
    entity.currPos.copy(this.placement.position);
    entity.currQuat.copy(this.placement.quaternion);

    this.restoreDynamicState(held, new THREE.Vector3(0, 0, 0));
    this.physics.syncEntityInterpolation(entity);

    this.events.push({
      kind: 'place',
      material: entity.kind,
      position: this.placement.position.clone(),
      strength: THREE.MathUtils.clamp(0.3 + held.mass * 0.12, 0.3, 0.9),
    });

    this.clearHeldStateOnly();
    return true;
  }

  public tryDrop(
    playerHorizVel: THREE.Vector3,
    isSlowed: boolean,
    forceRelease = false,
    playerCollider?: RAPIER.Collider,
    playerBody?: RAPIER.RigidBody
  ): boolean {
    if (!this.held) return false;
    const held = this.held;
    const entity = held.entity;
    if (!this.physics.isEntityValid(held.id, held.generation)) {
      this.clearHeldStateOnly();
      return false;
    }

    if (this.spectral && (!playerCollider || !playerBody ||
      this.isSpectralPoseBlocked(playerCollider, playerBody, new THREE.Vector3().copy(playerBody.translation()), undefined, undefined, true))) return false;

    let dropPos = held.safePos.clone();
    if (!this.spectral && playerCollider && playerBody && this.testEntityOverlapAt(held, dropPos, held.safeQuat, playerCollider, playerBody, true)) {
      const pTrans = playerBody.translation();
      const away = dropPos.clone().sub(this.tmpVecA.set(pTrans.x, pTrans.y, pTrans.z)).setY(0);
      if (away.lengthSq() > 1e-4) {
        away.normalize().multiplyScalar(0.35);
        dropPos = this.sweepEntityTranslation(held, dropPos, held.safeQuat, away, playerCollider, playerBody);
      }
      if (!forceRelease && this.testEntityOverlapAt(held, dropPos, held.safeQuat, playerCollider, playerBody, true)) {
        this.events.push({
          kind: 'blocked',
          material: entity.kind,
          position: held.safePos.clone(),
          strength: 0.4,
        });
        return false;
      }
    }

    entity.body.setTranslation(dropPos, true);
    entity.body.setRotation(held.safeQuat, true);
    entity.currPos.copy(dropPos);
    entity.currQuat.copy(held.safeQuat);

    const maxInherit = isSlowed ? 1.2 : CONFIG.carry.maxDropInheritSpeed;
    const dropVel = playerHorizVel.clone().clampLength(0, maxInherit);
    if (forceRelease && dropVel.lengthSq() > 1) dropVel.multiplyScalar(0.5);

    this.restoreDynamicState(held, dropVel);
    this.physics.syncEntityInterpolation(entity);

    this.events.push({
      kind: 'drop',
      material: entity.kind,
      position: dropPos,
      strength: 0.45,
    });

    this.clearHeldStateOnly();
    return true;
  }

  public startThrowCharge(): boolean {
    if (!this.held) return false;
    this.phase = 'charging_throw';
    this.throwChargeSec = 0;
    return true;
  }

  public releaseThrow(
    camPos: THREE.Vector3,
    camDir: THREE.Vector3,
    playerVel: THREE.Vector3,
    playerCollider: RAPIER.Collider,
    playerBody: RAPIER.RigidBody
  ): boolean {
    if (!this.held) return false;
    const held = this.held;
    const entity = held.entity;
    if (!this.physics.isEntityValid(held.id, held.generation)) {
      this.clearHeldStateOnly();
      return false;
    }

    const charge = THREE.MathUtils.clamp(this.throwChargeSec / CONFIG.carry.throwChargeMaxSec, 0, 1);

    if (this.spectral && this.isSpectralPoseBlocked(playerCollider, playerBody,
      new THREE.Vector3().copy(playerBody.translation()), undefined, undefined, true)) {
      this.cancelCharge();
      return false;
    }

    // Find crosshair aim target so 3P throws travel cleanly toward what the player aims at
    const aimHit = this.physics.world.castRay(
      new RAPIER.Ray(camPos, camDir),
      28,
      true,
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
      undefined,
      undefined,
      undefined,
      (col) => col.handle !== playerCollider.handle && col.parent()?.handle !== playerBody.handle && col.parent()?.handle !== entity.body.handle
    );
    const aimTarget = this.tmpVecA.copy(camPos).addScaledVector(
      camDir,
      aimHit ? Math.max(2.2, aimHit.timeOfImpact) : 20
    );
    const throwDir = aimTarget.sub(held.safePos);
    if (throwDir.lengthSq() < 0.04) {
      throwDir.copy(camDir);
    } else {
      throwDir.normalize();
    }

    const massFactor = THREE.MathUtils.clamp(1.18 - held.mass * 0.11, 0.45, 1.15);
    const baseSpeed = THREE.MathUtils.lerp(CONFIG.carry.minThrowSpeed, CONFIG.carry.maxThrowSpeed, charge) * massFactor;

    const launchVel = throwDir.multiplyScalar(baseSpeed);
    launchVel.addScaledVector(playerVel, CONFIG.carry.playerVelInheritThrow);
    if (charge > 0.15) launchVel.y += 1.2 * charge;
    launchVel.clampLength(0, CONFIG.carry.maxTotalThrowSpeed);

    entity.body.setTranslation(held.safePos, true);
    entity.body.setRotation(held.safeQuat, true);
    entity.currPos.copy(held.safePos);
    entity.currQuat.copy(held.safeQuat);

    this.restoreDynamicState(held, launchVel, true);
    const spin = new THREE.Vector3(
      (Math.random() - 0.5) * 2.2,
      (Math.random() - 0.5) * 2.4,
      (Math.random() - 0.5) * 2.2
    ).multiplyScalar(0.35 + charge * 0.65);
    entity.body.setAngvel({ x: spin.x, y: spin.y, z: spin.z }, true);
    entity.impactBornTick = -100;
    this.physics.syncEntityInterpolation(entity);

    this.events.push({
      kind: 'throw',
      material: entity.kind,
      position: held.safePos.clone(),
      strength: THREE.MathUtils.clamp(0.35 + charge * 0.65, 0.35, 1),
    });

    this.clearHeldStateOnly();
    return true;
  }

  private restoreDynamicState(held: HeldItemState, linvel: THREE.Vector3, forceCcd = false): void {
    const body = held.entity.body;
    this.physics.setHeldEntityId(null);

    body.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
    body.setGravityScale(held.gravityScale, true);
    body.enableCcd(forceCcd || held.ccdEnabled || linvel.length() > CONFIG.physics.ccdSpeedThreshold);
    for (const state of held.colliderStates) {
      this.physics.setPhaseParticipant(state.collider, false);
      if (state.collider.isValid()) {
        state.collider.setSolverGroups(state.solverGroups);
        state.collider.setCollisionGroups(state.collisionGroups);
      }
    }
    body.setLinvel({ x: linvel.x, y: linvel.y, z: linvel.z }, true);
    body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    body.wakeUp();

    this.physics.world.propagateModifiedBodyPositionsToColliders();
    this.physics.world.updateSceneQueries();
  }

  private clearHeldStateOnly(): void {
    for (const state of this.held?.colliderStates ?? []) this.physics.setPhaseParticipant(state.collider, false);
    this.physics.setHeldEntityId(null);
    this.held = null;
    this.phase = 'empty';
    this.throwChargeSec = 0;
    this.placement.valid = false;
    this.placement.visible = false;
    this.clearPlacementGhost();
  }

  private clearHoverOutline(): void {
    if (this.hoverOutline) {
      this.scene.remove(this.hoverOutline);
      this.hoverOutline.geometry.dispose();
      (this.hoverOutline.material as THREE.Material).dispose();
      this.hoverOutline = null;
      this.hoverOutlineKey = '';
    }
  }

  private clearPlacementGhost(): void {
    if (this.placementGhost) {
      this.scene.remove(this.placementGhost);
      this.placementGhost.geometry.dispose();
      (this.placementGhost.material as THREE.Material).dispose();
      this.placementGhost = null;
    }
  }

  private updateTargetHover(
    playerCurrPos: THREE.Vector3,
    playerFeetY: number,
    playerCollider: RAPIER.Collider,
    playerBody: RAPIER.RigidBody,
    camPos: THREE.Vector3,
    camDir: THREE.Vector3,
    orbitDist: number,
    extendedReach: boolean,
    playerHorizSpeed = 0,
    isSlowed = false
  ): void {
    const clearHover = () => {
      this.hoverInfo = { status: 'none', entityId: null, label: '', weightClass: 'none', distance: 0 };
      this.hoverEntity = null;
      this.clearHoverOutline();
    };

    if (!isSlowed && playerHorizSpeed > 16) {
      clearHover();
      return;
    }

    const scaleReachMult = THREE.MathUtils.clamp(Math.sqrt(this.playerScale), 0.65, 2.4);
    const scaleDimMult = this.scaleCarryStrength ? THREE.MathUtils.clamp(this.playerScale, 0.5, 2.5) : 1.0;
    const scaleMassMult = this.scaleCarryStrength ? THREE.MathUtils.clamp(this.playerScale * this.playerScale, 0.4, 8.0) : 1.0;
    const reach = (extendedReach ? CONFIG.carry.extendedReachDist : CONFIG.carry.reachDist) * scaleReachMult;
    const rayDist = orbitDist * THREE.MathUtils.clamp(Math.pow(this.playerScale, 0.85), 0.28, 3.8) + reach + 1.8;

    const hit = this.physics.world.castRay(
      new RAPIER.Ray(camPos, camDir),
      rayDist,
      true,
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
      undefined,
      playerCollider,
      playerBody
    );

    if (!hit) {
      clearHover();
      return;
    }

    const entity = this.physics.getEntityByCollider(hit.collider);
    if (!entity || entity.isFixed || entity.temporallyFrozen) {
      clearHover();
      return;
    }

    const hitPoint = this.tmpVecA.copy(camPos).addScaledVector(camDir, hit.timeOfImpact);
    const chestPos = this.tmpVecB.set(playerCurrPos.x, playerFeetY + 1.24 * this.playerScale, playerCurrPos.z);

    // Measure reach from player's hands/chest to the hit point (or entity surface if slightly closer).
    const centerDist = Math.max(0, chestPos.distanceTo(entity.currPos) - entity.assembly.boundingRadius * 0.55);
    const pointDist = chestPos.distanceTo(hitPoint);
    const dist = Math.min(pointDist, Math.max(pointDist * 0.85, centerDist));

    if (dist > reach) {
      clearHover();
      return;
    }

    const label = describeEntity(entity);
    const mass = entity.body.mass();
    const weightClass = classifyWeight(mass / scaleMassMult);
    const size = this.tmpVecC.subVectors(entity.assembly.max, entity.assembly.min);
    const maxDim = Math.max(size.x, size.y, size.z);
    const minDim = Math.min(size.x, size.y, size.z);

    // Ignore tiny debris fragments
    if (minDim < CONFIG.carry.minDim * Math.min(1, this.playerScale)) {
      clearHover();
      return;
    }

    // Check line of sight from player chest/shoulder to the object hit point
    const toTarget = hitPoint.clone().sub(chestPos);
    const losLen = toTarget.length();
    if (losLen > 0.12) {
      toTarget.divideScalar(losLen);
      const losHit = this.physics.world.castRay(
        new RAPIER.Ray(chestPos, toTarget),
        losLen - 0.06,
        true,
        RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
        undefined,
        playerCollider,
        playerBody,
        (col) => col.parent()?.handle !== entity.body.handle
      );
      if (losHit) {
        clearHover();
        return;
      }
    }

    const effMaxDim = CONFIG.carry.maxDim * scaleDimMult;
    const effMaxMass = CONFIG.carry.maxMass * scaleMassMult;
    if (maxDim > effMaxDim) {
      if (maxDim <= effMaxDim * 1.6 && mass <= effMaxMass * 3.0 && playerHorizSpeed < 8) {
        this.hoverEntity = entity;
        this.hoverInfo = { status: 'too_large', entityId: entity.id, label, weightClass, distance: dist };
        this.clearHoverOutline();
      } else {
        clearHover();
      }
      return;
    }

    if (mass > effMaxMass) {
      if (mass <= effMaxMass * 3.0 && playerHorizSpeed < 8) {
        this.hoverEntity = entity;
        this.hoverInfo = { status: 'too_heavy', entityId: entity.id, label, weightClass, distance: dist };
        this.clearHoverOutline();
      } else {
        clearHover();
      }
      return;
    }

    this.hoverEntity = entity;
    this.hoverInfo = { status: 'valid', entityId: entity.id, label, weightClass, distance: dist };

    const key = `${entity.id}:${entity.generation}`;
    if (this.hoverOutlineKey !== key) {
      this.clearHoverOutline();
      this.hoverOutline = buildAssemblyOutline(entity.assembly, 0xe9c582, 0.72);
      this.hoverOutlineKey = key;
      this.scene.add(this.hoverOutline);
    }
  }

  private advanceHeldTransform(
    realDt: number,
    playerCurrPos: THREE.Vector3,
    playerFeetY: number,
    playerCollider: RAPIER.Collider,
    playerBody: RAPIER.RigidBody,
    yaw: number,
    pitch: number,
    viewMode: ViewMode
  ): void {
    const held = this.held;
    if (!held) return;

    held.acquireElapsed = Math.min(CONFIG.carry.acquireBlendSec, held.acquireElapsed + realDt);
    const acquireT = held.acquireElapsed / Math.max(0.01, CONFIG.carry.acquireBlendSec);

    const playerYawQuat = this.tmpQuatA.setFromAxisAngle(UP, yaw);
    let candidateManual = held.manualRot;
    if (Math.abs(held.pendingRotYaw) > 1e-5 || Math.abs(held.pendingRotPitch) > 1e-5) {
      const qY = new THREE.Quaternion().setFromAxisAngle(UP, held.pendingRotYaw);
      const qP = new THREE.Quaternion().setFromEuler(this.tmpEuler.set(held.pendingRotPitch, 0, 0));
      candidateManual = held.manualRot.clone().premultiply(qY).multiply(qP).normalize();
      held.pendingRotYaw = 0;
      held.pendingRotPitch = 0;
    }
    const desiredQuat = playerYawQuat.clone().multiply(candidateManual).multiply(held.heldRelQuat).normalize();

    const pitchClamped = THREE.MathUtils.clamp(pitch, -0.45, 0.55);
    const sinY = Math.sin(yaw);
    const cosY = Math.cos(yaw);
    const horizForward = new THREE.Vector3(-sinY, 0, -cosY);
    const holdDist = THREE.MathUtils.clamp(0.68 * this.playerScale + held.maxHalfExtent * 0.92, 0.45 * this.playerScale, 1.42 * Math.max(1, this.playerScale));
    const baseHeight = viewMode === 'first' ? playerFeetY + 1.30 * this.playerScale : playerFeetY + 1.15 * this.playerScale;

    const chestPos = new THREE.Vector3(playerCurrPos.x, baseHeight, playerCurrPos.z);
    const aimForward = horizForward.clone()
      .multiplyScalar(Math.cos(pitchClamped))
      .addScaledVector(UP, Math.sin(pitchClamped))
      .normalize();

    let safeHoldDist = holdDist;
    const holdLos = this.spectral ? null : this.physics.world.castRay(
      new RAPIER.Ray(chestPos, aimForward),
      holdDist + held.maxHalfExtent * 0.55,
      true,
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
      undefined,
      undefined,
      undefined,
      (col) => this.isWorldObstacleForCarry(col, held, playerCollider, playerBody)
    );
    if (holdLos) {
      safeHoldDist = Math.max(0.46, holdLos.timeOfImpact - held.maxHalfExtent * 0.45);
    }

    const desiredPos = chestPos.clone().addScaledVector(aimForward, safeHoldDist);
    // Keep slightly above ground
    const minWorldY = playerFeetY + held.halfExtents.y * 0.45 + 0.04;
    if (desiredPos.y < minWorldY) desiredPos.y = minWorldY;

    // 1. Check rotation safety first
    let nextQuat = held.safeQuat.clone();
    const candidateQuat = held.safeQuat.clone().slerp(desiredQuat, 1 - Math.exp(-realDt * 22));
    if (this.spectral || !this.testEntityOverlapAt(held, held.safePos, candidateQuat, playerCollider, playerBody, false)) {
      nextQuat = candidateQuat;
      held.manualRot.copy(candidateManual);
    }

    // 2. Smooth real-time approach + swept shape collision
    const followSpeed = THREE.MathUtils.lerp(18, 34, acquireT);
    const alpha = 1 - Math.exp(-realDt * followSpeed);
    const stepTarget = held.safePos.clone().lerp(desiredPos, alpha);
    const delta = stepTarget.sub(held.safePos);
    const maxStepDist = Math.max(0.45, 72 * realDt);
    if (delta.length() > maxStepDist) delta.setLength(maxStepDist);

    const sweptPos = this.spectral ? held.safePos.clone().add(delta)
      : this.sweepEntityTranslation(held, held.safePos, nextQuat, delta, playerCollider, playerBody);
    const separation = sweptPos.distanceTo(desiredPos);

    if (!this.spectral && separation > CONFIG.carry.snagAutoDropDist && acquireT >= 0.99) {
      this.tryDrop(new THREE.Vector3(), false, true);
      return;
    }

    held.blockedWarning = sweptPos.distanceTo(held.safePos.clone().add(delta)) > 0.04 && separation > 0.34;
    held.blockingDelta.subVectors(desiredPos, sweptPos);

    held.safePos.copy(sweptPos);
    held.safeQuat.copy(nextQuat);

    const entity = held.entity;
    entity.prevPos.copy(entity.currPos);
    entity.prevQuat.copy(entity.currQuat);
    entity.currPos.copy(sweptPos);
    entity.currQuat.copy(nextQuat);

    entity.body.setTranslation(sweptPos, true);
    entity.body.setRotation(nextQuat, true);
    entity.body.setNextKinematicTranslation(sweptPos);
    entity.body.setNextKinematicRotation(nextQuat);
  }

  private updatePlacementPreview(
    playerCurrPos: THREE.Vector3,
    playerFeetY: number,
    playerCollider: RAPIER.Collider,
    playerBody: RAPIER.RigidBody,
    camPos: THREE.Vector3,
    camDir: THREE.Vector3,
    orbitDist: number
  ): void {
    const held = this.held;
    if (!held) return;

    const rayDist = orbitDist + CONFIG.carry.placeReachDist + 1.0;
    const hit = this.physics.world.castRayAndGetNormal(
      new RAPIER.Ray(camPos, camDir),
      rayDist,
      true,
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
      undefined,
      undefined,
      undefined,
      (col) => this.isWorldObstacleForCarry(col, held, playerCollider, playerBody)
    );

    if (!hit) {
      this.placement.valid = false;
      this.placement.visible = false;
      return;
    }

    const hitPoint = this.tmpVecA.copy(camPos).addScaledVector(camDir, hit.timeOfImpact);
    const hitNormal = this.tmpVecB.set(hit.normal.x, hit.normal.y, hit.normal.z).normalize();
    const chestPos = this.tmpVecC.set(playerCurrPos.x, playerFeetY + 1.24, playerCurrPos.z);

    const reachDist = chestPos.distanceTo(hitPoint);
    if (reachDist > CONFIG.carry.placeReachDist + 0.5) {
      this.placement.valid = false;
      this.placement.visible = false;
      return;
    }

    const placeQuat = held.safeQuat.clone();
    const lowestY = computeLowestLocalY(held.entity.assembly, placeQuat);
    const placePos = new THREE.Vector3(hitPoint.x, hitPoint.y - lowestY + 0.015, hitPoint.z);

    let valid = true;
    let reason = '';

    if (hitNormal.y < CONFIG.carry.placeMinNormalY) {
      valid = false;
      reason = 'Surface too steep';
    } else if (reachDist > CONFIG.carry.placeReachDist) {
      valid = false;
      reason = 'Too far';
    } else {
      // Check LOS from chest to placement point
      const toPlace = placePos.clone().sub(chestPos);
      const len = toPlace.length();
      if (len > 0.15) {
        toPlace.divideScalar(len);
        const losHit = this.physics.world.castRay(
          new RAPIER.Ray(chestPos, toPlace),
          Math.max(0.05, len - held.maxHalfExtent * 0.45),
          true,
          RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
          undefined,
          undefined,
          undefined,
          (col) => this.isWorldObstacleForCarry(col, held, playerCollider, playerBody)
        );
        if (losHit && losHit.collider.handle !== hit.collider.handle) {
          valid = false;
          reason = 'Blocked';
        }
      }

      if (valid && this.testEntityOverlapAt(held, placePos, placeQuat, playerCollider, playerBody, true)) {
        valid = false;
        reason = 'Obstructed';
      }

      if (valid && this.spectral && this.isSpectralPoseBlocked(playerCollider, playerBody, playerCurrPos, undefined,
        { position: placePos, quaternion: placeQuat })) {
        valid = false;
        reason = 'Matter at release pose';
      }

      // Sweep from current safe pose (allowing natural lift up onto tabletops) to prevent placing through walls
      if (valid && !this.spectral) {
        const liftStart = new THREE.Vector3(held.safePos.x, Math.max(held.safePos.y, placePos.y + 0.02), held.safePos.z);
        const startBlocked = liftStart.y > held.safePos.y + 0.01 &&
          this.testEntityOverlapAt(held, liftStart, placeQuat, playerCollider, playerBody, false);
        const sweepOrigin = startBlocked ? held.safePos : liftStart;
        const sweepDelta = placePos.clone().sub(sweepOrigin);
        const sweptEnd = this.sweepEntityTranslation(held, sweepOrigin, placeQuat, sweepDelta, playerCollider, playerBody);
        if (sweptEnd.distanceTo(placePos) > 0.18) {
          valid = false;
          reason = 'Path blocked';
        }
      }
    }

    this.placement.valid = valid;
    this.placement.visible = true;
    this.placement.position.copy(placePos);
    this.placement.quaternion.copy(placeQuat);
    this.placement.reason = reason;
  }

  private isWorldObstacleForCarry(
    col: RAPIER.Collider,
    held: HeldItemState,
    playerCollider: RAPIER.Collider,
    playerBody: RAPIER.RigidBody
  ): boolean {
    if (col.isSensor()) return false;
    if (col.handle === playerCollider.handle) return false;
    if (this.portalHostBypassPredicate?.(col)) return false;
    const parent = col.parent();
    if (parent && (parent.handle === playerBody.handle || parent.handle === held.entity.body.handle)) {
      return false;
    }
    return true;
  }

  private testEntityOverlapAt(
    held: HeldItemState,
    pos: THREE.Vector3,
    quat: THREE.Quaternion,
    playerCollider: RAPIER.Collider,
    playerBody: RAPIER.RigidBody,
    checkPlayerOverlap: boolean
  ): boolean {
    for (const state of held.colliderStates) {
      const worldOffset = state.localOffset.clone().applyQuaternion(quat).add(pos);
      const worldRot = quat.clone().multiply(state.localQuat);
      const hit = this.physics.world.intersectionWithShape(
        worldOffset,
        { x: worldRot.x, y: worldRot.y, z: worldRot.z, w: worldRot.w },
        state.collider.shape,
        RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
        undefined,
        undefined,
        undefined,
        (col) => {
          if (col.isSensor()) return false;
          if (this.portalHostBypassPredicate?.(col)) return false;
          const parent = col.parent();
          if (parent && parent.handle === held.entity.body.handle) return false;
          if (!checkPlayerOverlap && (col.handle === playerCollider.handle || parent?.handle === playerBody.handle)) {
            return false;
          }
          return true;
        }
      );
      if (hit) return true;
    }
    return false;
  }

  private sweepEntityTranslation(
    held: HeldItemState,
    startPos: THREE.Vector3,
    quat: THREE.Quaternion,
    delta: THREE.Vector3,
    playerCollider: RAPIER.Collider,
    playerBody: RAPIER.RigidBody
  ): THREE.Vector3 {
    const pos = startPos.clone();
    const rem = delta.clone();

    for (let iter = 0; iter < 3 && rem.lengthSq() > 1e-7; iter++) {
      let earliestToi = 1.0;
      let hitNormal: THREE.Vector3 | null = null;

      for (const state of held.colliderStates) {
        const shapePos = state.localOffset.clone().applyQuaternion(quat).add(pos);
        const shapeRot = quat.clone().multiply(state.localQuat);
        const hit = this.physics.world.castShape(
          shapePos,
          { x: shapeRot.x, y: shapeRot.y, z: shapeRot.z, w: shapeRot.w },
          rem,
          state.collider.shape,
          0.014,
          earliestToi,
          false,
          RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
          undefined,
          undefined,
          undefined,
          (col) => this.isWorldObstacleForCarry(col, held, playerCollider, playerBody)
        );
        if (hit && hit.time_of_impact < earliestToi) {
          earliestToi = THREE.MathUtils.clamp(hit.time_of_impact, 0, 1);
          hitNormal = new THREE.Vector3(hit.normal1.x, hit.normal1.y, hit.normal1.z).normalize();
        }
      }

      if (!hitNormal) {
        pos.add(rem);
        break;
      }

      const safeFrac = Math.max(0, earliestToi - 0.004);
      pos.addScaledVector(rem, safeFrac);
      rem.multiplyScalar(1 - safeFrac);

      const inward = -rem.dot(hitNormal);
      if (inward > 0) {
        rem.addScaledVector(hitNormal, inward);
      } else {
        break;
      }
      if (earliestToi === 0) {
        pos.addScaledVector(hitNormal, 0.004);
      }
    }

    return pos;
  }
}
