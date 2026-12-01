import { LEGACY_VALLEY, inDistrictStreet } from './districtLayout';
import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { LoadedCharacterAssets } from './assetLoader';
import { ElementalPoseInput, SorcererCharacter } from './character';
import { CONFIG, PropMaterialKind, PhaseSettings, SuperSpeedSettings, ViewMode } from './config';
import { FlightMotion } from './flight';
import { velocityAtPoint } from './impact';
import { PhysicsRegistry } from './physics';
import { CarryWeightClass, SuperSpeedMotion } from './superSpeed';
import { phaseEdge, phaseSupport, phaseTerrainHeight } from './phaseGeometry';
import { getTerrainHeight, isInWaterZone } from './terrain';

const upright = { x: 0, y: 0, z: 0, w: 1 };
const flightSkin = 0.02;

export type PhaseState = 'solid' | 'selective' | 'full' | 'embedded';

export class PlayerController {
  public flightDestruction: () => number = () => 1;
  public onFlightCollision?: (lostNormalSpeed: number, speed: number) => void;
  public camera: THREE.PerspectiveCamera;
  private physics: PhysicsRegistry;
  private scene: THREE.Scene;
  private controller!: RAPIER.KinematicCharacterController;
  public phaseState: PhaseState = 'solid';
  public spectralReducedMotion = false;
  public phaseBoundary = '';
  private phaseContacts?: { groups: number; impulses: boolean };
  private readonly phaseVelocity = new THREE.Vector3();
  private readonly phaseTarget = new THREE.Vector3();
  private readonly phaseInput = new THREE.Vector3();
  private body!: RAPIER.RigidBody;
  private collider!: RAPIER.Collider;

  public character: SorcererCharacter;
  public readonly flight = new FlightMotion();
  public readonly superSpeed = new SuperSpeedMotion();
  private superSpeedActive = false;
  private superSpeedTick = 0;
  private readonly recentSpeedContacts = new Map<number, number>();
  private lastSpeedHitBlockingWall = false;
  private readonly speedSweepVel = new THREE.Vector3();
  private readonly speedContactPoint = new THREE.Vector3();
  private currentCamRoll = 0;
  private currentCarryPose: CarryWeightClass = 'none';
  private carryBlockDir: THREE.Vector3 | null = null;
  private heldBodyHandle?: number;
  private superSpeedReducedFx = false;
  private teleportAimActive = false;
  private teleportTriggerAge = 10;
  private swapAimActive = false;
  private swapTriggerAge = 10;
  private elementalPose: ElementalPoseInput | undefined;
  private readonly flightInput = new THREE.Vector3();
  private readonly contactNormal = new THREE.Vector3();
  private readonly flightSweepVelocity = new THREE.Vector3();
  private readonly flightContactPoint = new THREE.Vector3();
  private readonly recentFlightContacts = new Map<number, number>();
  private readonly flightTangencies = new Set<number>();
  private flightTick = 0;
  private cameraProbe = new RAPIER.Ball(0.18);
  private cameraShoulderFraction = 1;
  private cameraPullback = 0;
  private portalRollImpulse = 0;
  public portalHostBypassPredicate?: (collider: RAPIER.Collider) => boolean;

  public yaw = 0;
  public pitch = 0;
  public viewMode: ViewMode = 'third';
  public sensitivity = CONFIG.player.mouseSensitivity;

  public orbitDist = CONFIG.player.thirdPersonDefaultDist;
  private currentCamDist = CONFIG.player.thirdPersonDefaultDist;
  private inFocusAim = false;

  private horizVel = new THREE.Vector3();
  private verticalVel = 0;
  private grounded = false;
  public cameraMotion = 1;
  public defeatedPose = false;
  private stepDistance = 0;
  public readonly groundContacts: {
    position: THREE.Vector3; surface: PropMaterialKind | 'grass'; landing: boolean; strength: number; landingSpeed: number;
  }[] = [];
  private coyoteRemainingMs = 0;
  private jumpBufferRemainingMs = 0;
  private bobTimer = 0;
  private accumulator = 0;
  private castTriggerAge = 10;
  private meleeAge = 10;
  private meleeKick = false;
  private hitAge = 10;
  private hitWeight = 0;
  private guardAge = 10;
  private castAimHoldTimer = 0;
  private lastCastAngleRad = 0;

  private prevPos = new THREE.Vector3();
  private currPos = new THREE.Vector3();
  private characterFacingYaw = 0;

  private keys = new Set<string>();
  private movementEnabled = true;
  private lookEnabled = true;
  private overviewMode = false;

  private capsuleHalfHeight = CONFIG.player.capsuleHalfHeight;
  private capsuleRadius = CONFIG.player.capsuleRadius;
  private capsuleCenterYFromFloor =
    CONFIG.player.capsuleHalfHeight + CONFIG.player.capsuleRadius;
  private eyeOffsetFromCapsuleCenter =
    CONFIG.player.eyeHeight - (CONFIG.player.capsuleHalfHeight + CONFIG.player.capsuleRadius);
  private flightCapsule = new RAPIER.Capsule(CONFIG.player.capsuleHalfHeight, CONFIG.player.capsuleRadius);
  public scale = 1.0;

  constructor(
    camera: THREE.PerspectiveCamera,
    physics: PhysicsRegistry,
    scene: THREE.Scene,
    charAssets: LoadedCharacterAssets
  ) {
    this.camera = camera;
    this.physics = physics;
    this.scene = scene;
    this.character = new SorcererCharacter(charAssets);
  }

  public init(): void {
    const world = this.physics.world;
    this.controller = world.createCharacterController(0.02);
    this.controller.enableAutostep(0.35, 0.25, true);
    this.controller.enableSnapToGround(0.28);
    this.controller.setMaxSlopeClimbAngle((47 * Math.PI) / 180);
    this.controller.setMinSlopeSlideAngle((53 * Math.PI) / 180);
    this.controller.setApplyImpulsesToDynamicBodies(true);
    this.controller.setCharacterMass(65);

    const [sx, sz] = CONFIG.world.spawnPos;
    const sy = getTerrainHeight(sx, sz) + this.capsuleCenterYFromFloor;
    const bodyDesc = RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(sx, sy, sz);
    this.body = world.createRigidBody(bodyDesc);

    const colDesc = RAPIER.ColliderDesc.capsule(this.capsuleHalfHeight, this.capsuleRadius);
    this.collider = world.createCollider(colDesc, this.body);

    this.scene.add(this.character.root);
    this.reset();
  }

  public selectCharacter(assets: LoadedCharacterAssets): void {
    const oldRoot = this.character.root;
    const character = new SorcererCharacter(assets);
    character.root.position.copy(oldRoot.position);
    character.root.quaternion.copy(oldRoot.quaternion);
    character.root.scale.setScalar(this.scale);
    character.root.visible = oldRoot.visible;
    this.scene.remove(oldRoot);
    this.character.dispose();
    this.scene.add(character.root);
    this.character = character;
  }

  public getColliderHandle(): number {
    return this.collider.handle;
  }

  public getCollider(): RAPIER.Collider {
    return this.collider;
  }

  public getBody(): RAPIER.RigidBody {
    return this.body;
  }

  public getSolidCollisionGroups(): number {
    return this.phaseContacts?.groups ?? this.collider.collisionGroups();
  }

  public setPhaseState(state: PhaseState): void {
    if (this.phaseState === state) return;
    const previous = this.phaseState;
    if (previous === 'solid') {
      this.phaseContacts = { groups: this.collider.collisionGroups(), impulses: this.controller.applyImpulsesToDynamicBodies() };
      this.collider.setCollisionGroups(0);
      this.physics.setPhaseParticipant(this.collider, true);
      this.controller.setApplyImpulsesToDynamicBodies(false);
      this.carryBlockDir = null;
    }
    this.phaseState = state;
    this.coyoteRemainingMs = 0;
    this.jumpBufferRemainingMs = 0;
    this.phaseBoundary = '';
    if (state !== 'selective') this.grounded = false;
    if (state !== 'selective' || previous !== 'solid') this.verticalVel = 0;
    if (state === 'solid') {
      this.horizVel.clampLength(0, CONFIG.player.walkSpeed);
      this.syncPhasePose(this.currPos);
      const support = phaseSupport(this.physics, this.currPos.x, this.currPos.z,
        this.currPos.y - this.capsuleCenterYFromFloor, 0.04, 0);
      this.grounded = support !== undefined;
      this.restorePhaseContacts();
    } else if (state === 'embedded') {
      this.horizVel.set(0, 0, 0);
      this.phaseVelocity.set(0, 0, 0);
      this.syncPhasePose(this.currPos);
    } else if (state === 'full') {
      this.phaseVelocity.copy(this.horizVel);
      this.bobTimer = 0;
    } else if (previous === 'full') {
      this.horizVel.clampLength(0, CONFIG.player.walkSpeed);
    }
  }

  private restorePhaseContacts(): void {
    if (!this.phaseContacts) return;
    this.collider.setCollisionGroups(this.phaseContacts.groups);
    this.controller.setApplyImpulsesToDynamicBodies(this.phaseContacts.impulses);
    this.physics.setPhaseParticipant(this.collider, false);
    this.phaseContacts = undefined;
  }

  private syncPhasePose(center: THREE.Vector3): void {
    this.body.setTranslation(center, true);
    this.body.setNextKinematicTranslation(center);
    this.prevPos.copy(center);
    this.currPos.copy(center);
    this.physics.refreshSceneQueries();
  }

  public stepPhaseEjection(center: THREE.Vector3): void {
    this.prevPos.copy(this.currPos);
    this.currPos.copy(center);
    this.body.setNextKinematicTranslation(center);
    this.horizVel.set(0, 0, 0);
    this.verticalVel = 0;
    this.phaseVelocity.set(0, 0, 0);
    this.grounded = false;
  }

  public getHorizVel(): THREE.Vector3 {
    return this.horizVel;
  }

  public getVelocity(out = new THREE.Vector3()): THREE.Vector3 {
    return out.set(this.horizVel.x, this.verticalVel, this.horizVel.z);
  }

  public isGrounded(): boolean {
    return this.grounded;
  }

  public getCharacterFacingYaw(): number {
    return this.characterFacingYaw;
  }

  public getCapsuleDimensions(): {
    halfHeight: number;
    radius: number;
    centerYFromFloor: number;
    eyeOffsetFromCenter: number;
  } {
    return {
      halfHeight: this.capsuleHalfHeight,
      radius: this.capsuleRadius,
      centerYFromFloor: this.capsuleCenterYFromFloor,
      eyeOffsetFromCenter: this.eyeOffsetFromCapsuleCenter,
    };
  }

  public getEyePosition(out = new THREE.Vector3()): THREE.Vector3 {
    return out.set(
      this.currPos.x,
      this.currPos.y + this.eyeOffsetFromCapsuleCenter,
      this.currPos.z
    );
  }

  public getCameraOriginAndDir(outPos = new THREE.Vector3(), outDir = new THREE.Vector3()): void {
    const dir = this.getForwardVector();
    outDir.copy(dir);
    if (this.viewMode === 'first') {
      outPos.set(
        this.currPos.x,
        this.currPos.y + this.eyeOffsetFromCapsuleCenter,
        this.currPos.z
      );
      return;
    }
    const feetY = this.currPos.y - this.capsuleCenterYFromFloor;
    const pivot = new THREE.Vector3(this.currPos.x, feetY + CONFIG.player.thirdPersonPivotHeight * this.scale, this.currPos.z);
    const rightVec = new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    pivot.addScaledVector(rightVec, CONFIG.player.thirdPersonShoulderOffset * this.scale * this.cameraShoulderFraction);
    outPos.copy(pivot).addScaledVector(dir, -this.currentCamDist);
  }

  public setYawPitch(yaw: number, pitch: number): void {
    this.yaw = yaw;
    const minP = this.viewMode === 'third' ? CONFIG.player.thirdPersonMinPitch : -CONFIG.player.pitchLimitRad;
    const maxP = this.viewMode === 'third' ? CONFIG.player.thirdPersonMaxPitch : CONFIG.player.pitchLimitRad;
    this.pitch = THREE.MathUtils.clamp(pitch, minP, maxP);
    this.characterFacingYaw = this.yaw;
  }

  public setCameraRollImpulse(rollRad: number): void {
    this.portalRollImpulse = THREE.MathUtils.clamp(rollRad, -0.42, 0.42);
  }

  public getMoveSpeedScale(): number {
    return THREE.MathUtils.clamp(Math.sqrt(this.scale), 0.45, 2.5);
  }

  public getJumpSpeedScale(): number {
    return THREE.MathUtils.clamp(Math.sqrt(this.scale), 0.45, 2.5);
  }

  public getCameraScaleOrbitMultiplier(): number {
    return THREE.MathUtils.clamp(Math.pow(this.scale, 0.85), 0.28, 3.8);
  }

  public setScale(nextScale: number, anchorMode: 'feet' | 'center' = 'feet'): void {
    const s = THREE.MathUtils.clamp(nextScale, 0.1, 8.0);
    if (Math.abs(s - this.scale) < 1e-5) return;
    const prevCenterOffset = this.capsuleCenterYFromFloor;
    const feetY = this.currPos.y - prevCenterOffset;

    this.scale = s;
    this.capsuleHalfHeight = CONFIG.player.capsuleHalfHeight * s;
    this.capsuleRadius = CONFIG.player.capsuleRadius * s;
    this.capsuleCenterYFromFloor =
      (CONFIG.player.capsuleHalfHeight + CONFIG.player.capsuleRadius) * s;
    this.eyeOffsetFromCapsuleCenter =
      (CONFIG.player.eyeHeight - (CONFIG.player.capsuleHalfHeight + CONFIG.player.capsuleRadius)) * s;

    this.collider.setShape(new RAPIER.Capsule(this.capsuleHalfHeight, this.capsuleRadius));
    this.flightCapsule = new RAPIER.Capsule(this.capsuleHalfHeight, this.capsuleRadius);
    this.cameraProbe = new RAPIER.Ball(Math.max(0.05, 0.18 * Math.min(1.5, s)));

    this.controller.setOffset(0.02 * THREE.MathUtils.clamp(s, 0.35, 1.8));
    if (!this.flight.active) {
      this.controller.enableAutostep(0.35 * s, 0.25 * s, true);
      this.controller.enableSnapToGround(0.28 * s);
    }
    this.controller.setCharacterMass(THREE.MathUtils.clamp(65 * s * s * s, 2, 1200));

    if (anchorMode === 'feet') {
      const nextCenterY = feetY + this.capsuleCenterYFromFloor;
      this.currPos.y = nextCenterY;
      this.prevPos.y = nextCenterY;
    }
    this.body.setTranslation(this.currPos, true);
    this.body.setNextKinematicTranslation(this.currPos);
    this.character.root.scale.setScalar(s);

    const targetNear = THREE.MathUtils.clamp(0.08 * Math.min(1, s), 0.015, 0.08);
    if (Math.abs(this.camera.near - targetNear) > 0.002) {
      this.camera.near = targetNear;
      this.camera.updateProjectionMatrix();
    }
    this.currentCamDist = this.orbitDist * this.getCameraScaleOrbitMultiplier();
    this.physics.refreshSceneQueries();
  }

  public setSuperSpeedMode(active: boolean, settings?: SuperSpeedSettings, reducedEffects = false): void {
    this.superSpeedActive = active;
    this.superSpeedReducedFx = reducedEffects;
    this.superSpeed.reset();
    if (settings) {
      this.superSpeed.settings = { ...settings };
      this.superSpeed.perception.configure(settings);
    }
    this.recentSpeedContacts.clear();
    this.superSpeedTick = 0;
    this.currentCamRoll = 0;
    this.currentCarryPose = 'none';
    this.carryBlockDir = null;
    this.heldBodyHandle = undefined;
    this.teleportAimActive = false;
    this.teleportTriggerAge = 10;
    this.swapAimActive = false;
    this.swapTriggerAge = 10;
    this.elementalPose = undefined;

    if (active) {
      // Disable kinematic solver coupling so moving in 3% world time cannot amplify impulses by 1/s.
      this.collider.setSolverGroups(0);
      this.controller.setApplyImpulsesToDynamicBodies(false);
      this.body.setTranslation(this.currPos, true);
      this.body.setNextKinematicTranslation(this.currPos);
    } else {
      this.collider.setSolverGroups(0xffffffff);
      this.controller.setApplyImpulsesToDynamicBodies(true);
      this.controller.enableAutostep(0.35 * this.scale, 0.25 * this.scale, true);
      this.controller.enableSnapToGround(0.28 * this.scale);
      this.character.resetSpeedPose();
    }
  }

  public updateSuperSpeedSettings(settings: SuperSpeedSettings, reducedEffects: boolean): void {
    this.superSpeed.settings = { ...settings };
    this.superSpeed.perception.configure(settings);
    this.superSpeedReducedFx = reducedEffects;
  }

  public setOrbitDistance(dist: number): void {
    this.orbitDist = THREE.MathUtils.clamp(
      dist,
      CONFIG.player.thirdPersonMinDist,
      CONFIG.player.thirdPersonMaxDist
    );
  }

  public setViewMode(mode: ViewMode): void {
    if (this.inFocusAim) return;
    this.viewMode = mode;
    this.syncCamera(0, 0, 1);
  }

  public toggleViewMode(): ViewMode {
    if (this.inFocusAim) return this.viewMode;
    this.viewMode = this.viewMode === 'third' ? 'first' : 'third';
    this.syncCamera(0, 0, 1);
    return this.viewMode;
  }

  /**
   * V0.4: Preserve the player's current perspective (3P or 1P) during Focus Mode!
   * Simply turn the character toward the aim direction so casting poses align cleanly.
   */
  public setFocusAim(active: boolean): void {
    this.inFocusAim = active;
    if (active) {
      this.faceCameraDirection();
      this.syncCamera(0, 0, 1);
    }
  }

  public faceCameraDirection(): void {
    this.characterFacingYaw = this.yaw;
  }

  public triggerCastAnimation(slashAngleRad = 0): void {
    this.castTriggerAge = 0;
    this.castAimHoldTimer = 0.45;
    this.lastCastAngleRad = slashAngleRad;
    this.faceCameraDirection();
  }

  public triggerMeleeAnimation(kick: boolean): void {
    this.meleeAge = 0;
    this.meleeKick = kick;
    this.castAimHoldTimer = kick ? .29 : .22;
    this.faceCameraDirection();
  }

  public reactToHit(damage: number): void {
    this.hitAge = 0;
    this.hitWeight = Math.min(1, .23 + damage / 34);
  }

  public triggerGuardAnimation(): void {
    this.guardAge = 0;
  }

  public setTeleportAim(active: boolean): void {
    this.teleportAimActive = active;
    if (active) {
      this.faceCameraDirection();
    }
  }

  public triggerTeleportAnimation(): void {
    this.teleportTriggerAge = 0;
  }

  public setSwapAim(active: boolean): void {
    this.swapAimActive = active;
  }

  public triggerSwapAnimation(): void {
    this.swapTriggerAge = 0;
  }

  public setElementalPose(pose: ElementalPoseInput | undefined): void {
    this.elementalPose = pose;
  }

  public applyExternalImpulse(impulse: THREE.Vector3): void {
    if (!Number.isFinite(impulse.x) || !Number.isFinite(impulse.y) || !Number.isFinite(impulse.z)) return;
    this.horizVel.x += impulse.x;
    this.horizVel.z += impulse.z;
    const hLen = this.horizVel.length();
    if (hLen > 34) {
      this.horizVel.multiplyScalar(34 / hLen);
    }
    this.verticalVel = THREE.MathUtils.clamp(this.verticalVel + impulse.y, -30, 24);
    if (impulse.y > 0.35) {
      this.grounded = false;
      this.coyoteRemainingMs = 0;
    }
  }

  public liftSafely(deltaY: number): number {
    if (!Number.isFinite(deltaY) || deltaY <= 0.0005) return 0;
    this.controller.computeColliderMovement(
      this.collider,
      { x: 0, y: deltaY, z: 0 },
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
      undefined,
      (col) => this.isColliderValidForSpeedSweep(col, this.heldBodyHandle)
    );
    const corr = this.controller.computedMovement();
    if (corr.y > 0.0005) {
      const nextY = this.currPos.y + corr.y;
      this.currPos.y = nextY;
      this.prevPos.y = nextY;
      this.body.setTranslation(this.currPos, true);
      this.body.setNextKinematicTranslation(this.currPos);
      this.grounded = true;
      if (this.verticalVel < 0) this.verticalVel = 0;
    }
    return corr.y;
  }

  /**
   * Atomically relocate the player capsule & controller caches to a validated destination.
   * Preserves yaw/pitch and optionally stabilizes, retains, or overrides world-space momentum.
   */
  public teleportPose(
    destCenter: THREE.Vector3,
    options: {
      supported: boolean;
      surfaceNormal: THREE.Vector3;
      preserveMomentum: boolean;
      overrideVelocity?: THREE.Vector3;
    }
  ): void {
    this.body.setTranslation(destCenter, true);
    this.body.setNextKinematicTranslation(destCenter);
    this.prevPos.copy(destCenter);
    this.currPos.copy(destCenter);

    this.grounded = options.supported;
    this.coyoteRemainingMs = 0;
    this.jumpBufferRemainingMs = 0;
    this.bobTimer = 0;
    this.accumulator = 0;

    if (options.overrideVelocity) {
      this.horizVel.set(options.overrideVelocity.x, 0, options.overrideVelocity.z);
      this.verticalVel = options.overrideVelocity.y;
    } else if (!options.preserveMomentum) {
      this.horizVel.set(0, 0, 0);
      this.verticalVel = 0;
    }

    if ((options.overrideVelocity || options.preserveMomentum) && options.supported) {
      const n = options.surfaceNormal;
      const vn = this.horizVel.x * n.x + this.verticalVel * n.y + this.horizVel.z * n.z;
      if (vn < 0) {
        this.horizVel.x -= n.x * vn;
        this.horizVel.z -= n.z * vn;
        this.verticalVel = Math.max(0, this.verticalVel - n.y * vn);
      } else {
        this.verticalVel = Math.max(0, this.verticalVel);
      }
    }

    // Reset camera distance cache so obstruction clamping snaps immediately at destination.
    this.currentCamDist = this.orbitDist;
    this.cameraShoulderFraction = 1;
  }

  public snapshotRelocationState(): {
    center: THREE.Vector3;
    horizVel: THREE.Vector3;
    verticalVel: number;
    grounded: boolean;
    coyoteRemainingMs: number;
    jumpBufferRemainingMs: number;
    currentCamDist: number;
  } {
    return {
      center: this.currPos.clone(),
      horizVel: this.horizVel.clone(),
      verticalVel: this.verticalVel,
      grounded: this.grounded,
      coyoteRemainingMs: this.coyoteRemainingMs,
      jumpBufferRemainingMs: this.jumpBufferRemainingMs,
      currentCamDist: this.currentCamDist,
    };
  }

  public restoreRelocationState(snap: {
    center: THREE.Vector3;
    horizVel: THREE.Vector3;
    verticalVel: number;
    grounded: boolean;
    coyoteRemainingMs: number;
    jumpBufferRemainingMs: number;
    currentCamDist: number;
  }): void {
    this.body.setTranslation(snap.center, true);
    this.body.setNextKinematicTranslation(snap.center);
    this.prevPos.copy(snap.center);
    this.currPos.copy(snap.center);
    this.horizVel.copy(snap.horizVel);
    this.verticalVel = snap.verticalVel;
    this.grounded = snap.grounded;
    this.coyoteRemainingMs = snap.coyoteRemainingMs;
    this.jumpBufferRemainingMs = snap.jumpBufferRemainingMs;
    this.currentCamDist = snap.currentCamDist;
  }

  public isShowingFirstPersonViewmodel(): boolean {
    return this.viewMode === 'first' && !this.overviewMode;
  }

  public setOverviewMode(enabled: boolean): void {
    this.overviewMode = enabled;
    if (enabled) {
      const [sx, sz] = CONFIG.world.spawnPos;
      const sy = getTerrainHeight(sx, sz);
      this.character.root.visible = true;
      this.character.root.position.set(sx, sy, sz);
      this.character.root.rotation.y = this.yaw + Math.PI;
      this.camera.position.set(sx - 2.6, sy + 2.1, sz + 3.2);
      this.camera.lookAt(0, 4.0, 0);
    }
  }

  public safeSpawn(point: readonly [number, number] = CONFIG.world.spawnPos): THREE.Vector3 | undefined {
    const [sx, sz] = point;
    const shape = new RAPIER.Capsule(CONFIG.player.capsuleHalfHeight, CONFIG.player.capsuleRadius);
    for (const radius of [0, 1.8, 3.2, 5.4]) {
      for (let slot = 0; slot < (radius ? 8 : 1); slot++) {
        const angle = slot * Math.PI / 4;
        const x = sx + Math.cos(angle) * radius;
        const z = sz + Math.sin(angle) * radius;
        if (isInWaterZone(x, z)) continue;
        const terrain = getTerrainHeight(x, z);
        const clearanceProbe = .52;
        const supportRay = new RAPIER.Ray({ x, y: terrain + clearanceProbe, z }, { x: 0, y: -1, z: 0 });
        const support = this.physics.world.castRayAndGetNormal(supportRay, clearanceProbe + .10, false,
          RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, this.collider, this.body,
          (collider) => this.physics.isPhaseSupport(collider));
        const floor = support && support.normal.y > .65 ? Math.max(terrain, supportRay.origin.y - support.timeOfImpact) : terrain;
        const center = new THREE.Vector3(x, floor + CONFIG.player.capsuleHalfHeight + CONFIG.player.capsuleRadius + .055, z);
        const hit = this.physics.world.intersectionWithShape(center, { x: 0, y: 0, z: 0, w: 1 }, shape,
          RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, this.collider, this.body);
        if (!hit) return center;
      }
    }
    return undefined;
  }

  public reset(safeSpawn?: THREE.Vector3): void {
    this.setScale(1.0, 'feet');
    this.portalRollImpulse = 0;
    this.portalHostBypassPredicate = undefined;
    const [sx, sz] = safeSpawn ? [safeSpawn.x, safeSpawn.z] : CONFIG.world.spawnPos;
    const [lx, ly, lz] = CONFIG.world.spawnLookAt;
    const groundY = getTerrainHeight(sx, sz);
    const centerY = safeSpawn?.y ?? groundY + this.capsuleCenterYFromFloor;

    this.body.setTranslation({ x: sx, y: centerY, z: sz }, true);
    this.body.setNextKinematicTranslation({ x: sx, y: centerY, z: sz });
    this.physics.world.propagateModifiedBodyPositionsToColliders();
    this.physics.world.updateSceneQueries();
    const restorePhase = this.phaseContacts !== undefined;
    this.phaseState = 'solid';
    this.phaseVelocity.set(0, 0, 0);
    this.phaseBoundary = '';
    this.flight.reset();
    this.flightTick = 0;
    this.stepDistance = 0;
    this.groundContacts.length = 0;
    this.recentFlightContacts.clear();
    this.superSpeed.reset();
    this.superSpeedTick = 0;
    this.recentSpeedContacts.clear();
    this.currentCamRoll = 0;
    this.currentCarryPose = 'none';
    this.carryBlockDir = null;
    this.heldBodyHandle = undefined;
    this.teleportAimActive = false;
    this.teleportTriggerAge = 10;
    this.swapAimActive = false;
    this.swapTriggerAge = 10;
    this.elementalPose = undefined;
    if (!restorePhase && this.superSpeedActive) {
      this.collider.setSolverGroups(0);
      this.controller.setApplyImpulsesToDynamicBodies(false);
    } else if (!restorePhase) {
      this.collider.setSolverGroups(0xffffffff);
      this.setFlightController(false);
    }
    if (restorePhase) this.restorePhaseContacts();
    this.cameraPullback = 0;
    this.character.resetFlightPose();
    this.character.resetSpeedPose();
    this.prevPos.set(sx, centerY, sz);
    this.currPos.set(sx, centerY, sz);
    this.horizVel.set(0, 0, 0);
    this.verticalVel = 0;
    this.grounded = true;
    this.coyoteRemainingMs = 0;
    this.jumpBufferRemainingMs = 0;
    this.bobTimer = 0;
    this.accumulator = 0;
    this.inFocusAim = false;
    this.castTriggerAge = 10;
    this.meleeAge = this.hitAge = this.guardAge = 10;
    this.castAimHoldTimer = 0;
    this.currentCamDist = this.orbitDist;

    const dx = lx - sx;
    const dy = ly - (groundY + CONFIG.player.eyeHeight);
    const dz = lz - sz;
    this.yaw = Math.atan2(-dx, -dz);
    this.pitch = Math.atan2(dy, Math.hypot(dx, dz));
    this.characterFacingYaw = this.yaw;
    this.keys.clear();

    if (this.overviewMode) {
      this.setOverviewMode(true);
    } else {
      this.syncCamera(0, 0, 1);
    }
  }

  public setKey(code: string, down: boolean): void {
    if (down) {
      if (code === 'Space' && !this.flight.active && (this.phaseState === 'solid' || this.phaseState === 'selective') && !this.keys.has('Space')) {
        this.jumpBufferRemainingMs = CONFIG.player.jumpBufferMs;
      }
      this.keys.add(code);
    } else {
      this.keys.delete(code);
    }
  }

  public hasKey(code: string): boolean {
    return this.keys.has(code);
  }

  public getCenterPos(out = new THREE.Vector3()): THREE.Vector3 {
    return out.copy(this.currPos);
  }

  public clearInput(): void {
    this.keys.clear();
    this.jumpBufferRemainingMs = 0;
  }

  public freezeInterpolation(): void {
    this.prevPos.copy(this.currPos);
    this.accumulator = 0;
  }

  public toggleFlight(): void {
    this.jumpBufferRemainingMs = 0;
    this.coyoteRemainingMs = 0;
    this.bobTimer = 0;
    if (this.flight.active) {
      this.exitFlight(false);
      return;
    }
    this.flight.engage(this.getFeetPosition(), this.horizVel, this.verticalVel, this.grounded);
    this.recentFlightContacts.clear();
    this.grounded = false;
    this.setFlightController(true);
  }

  private setFlightController(active: boolean): void {
    this.controller.setApplyImpulsesToDynamicBodies(!active);
    if (active) {
      this.controller.disableAutostep();
      this.controller.disableSnapToGround();
    } else {
      this.controller.enableAutostep(0.35 * this.scale, 0.25 * this.scale, true);
      this.controller.enableSnapToGround(0.28 * this.scale);
    }
  }

  private exitFlight(landed: boolean): void {
    this.flight.disengage(landed);
    this.horizVel.copy(this.flight.velocity).setY(0).clampLength(0, CONFIG.flight.cruiseSpeed);
    this.verticalVel = landed ? 0 : THREE.MathUtils.clamp(this.flight.velocity.y, -18, 12);
    this.grounded = landed;
    this.setFlightController(false);
  }

  public setControlsEnabled(movement: boolean, look: boolean): void {
    this.movementEnabled = movement;
    this.lookEnabled = look;
  }

  public onWheelZoom(deltaY: number): number {
    if (this.viewMode !== 'third' || this.inFocusAim) return this.orbitDist;
    this.orbitDist = THREE.MathUtils.clamp(
      this.orbitDist + deltaY * 0.0022,
      CONFIG.player.thirdPersonMinDist,
      CONFIG.player.thirdPersonMaxDist
    );
    return this.orbitDist;
  }

  public onMouseMove(dx: number, dy: number): void {
    if (!this.lookEnabled) return;
    this.yaw -= dx * this.sensitivity;
    this.pitch -= dy * this.sensitivity;
    const minP =
      this.viewMode === 'third'
        ? CONFIG.player.thirdPersonMinPitch
        : -CONFIG.player.pitchLimitRad;
    const maxP =
      this.viewMode === 'third'
        ? CONFIG.player.thirdPersonMaxPitch
        : CONFIG.player.pitchLimitRad;
    this.pitch = THREE.MathUtils.clamp(this.pitch, minP, maxP);
  }

  public getPosition(): THREE.Vector3 {
    return new THREE.Vector3(
      this.currPos.x,
      this.currPos.y + this.eyeOffsetFromCapsuleCenter,
      this.currPos.z
    );
  }

  public getFeetPosition(): THREE.Vector3 {
    return new THREE.Vector3(
      this.currPos.x,
      this.currPos.y - this.capsuleCenterYFromFloor,
      this.currPos.z
    );
  }

  public getForwardVector(): THREE.Vector3 {
    const dir = new THREE.Vector3(0, 0, -1);
    dir.applyEuler(new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ'));
    return dir.normalize();
  }

  public getCastOriginWorld(): THREE.Vector3 {
    if (this.viewMode === 'first') {
      return this.camera.position.clone();
    }
    return this.character.getCastHandWorldPosition();
  }

  public setCarryState(weightClass: CarryWeightClass, blockDir?: THREE.Vector3 | null, heldBodyHandle?: number): void {
    this.currentCarryPose = weightClass;
    this.carryBlockDir = blockDir ? blockDir.clone() : null;
    this.heldBodyHandle = heldBodyHandle;
    this.superSpeed.carryWeightClass = weightClass;
    this.superSpeed.carryBlockingForward = !!blockDir;
  }

  public update(realDt: number, shakePitch = 0, shakeYaw = 0, sharedAlpha?: number): void {
    if (this.overviewMode) {
      this.character.update(realDt, {
        horizSpeed: 0,
        maxRunSpeed: CONFIG.player.sprintSpeed,
        grounded: true,
        verticalVel: 0,
        inFocus: false,
        castTriggerAge: 10,
        aimPitch: 0,
        castAngleRad: 0,
      });
      return;
    }

    this.castTriggerAge += realDt;
    this.meleeAge += realDt;
    this.hitAge += realDt;
    this.guardAge += realDt;
    this.teleportTriggerAge += realDt;
    this.swapTriggerAge += realDt;
    if (this.castAimHoldTimer > 0) {
      this.castAimHoldTimer = Math.max(0, this.castAimHoldTimer - realDt);
    }

    const fixedDt = CONFIG.player.fixedDt;
    if (sharedAlpha === undefined) {
      this.accumulator += realDt;
      let steps = 0;
      while (this.accumulator >= fixedDt && steps < CONFIG.physics.maxStepsPerFrame) {
        this.stepFixed(fixedDt);
        this.accumulator -= fixedDt;
        steps++;
      }
      this.accumulator = Math.min(this.accumulator, fixedDt * 2);
    }
    const alpha = sharedAlpha ?? Math.min(1, this.accumulator / fixedDt);

    const facingX = -Math.sin(this.characterFacingYaw);
    const facingZ = -Math.cos(this.characterFacingYaw);
    const planarSpeed = this.horizVel.length();
    const lockedFacing =
      this.viewMode === 'first' ||
      this.inFocusAim ||
      this.castAimHoldTimer > 0 ||
      this.currentCarryPose !== 'none' ||
      this.teleportAimActive ||
      (!!this.elementalPose && (this.elementalPose.holdBlend > 0.05 || this.elementalPose.age < 0.32));
    this.character.update(realDt, {
      strafe: (this.horizVel.x * -facingZ + this.horizVel.z * facingX) / Math.max(.3, planarSpeed),
      backward: this.horizVel.x * facingX + this.horizVel.z * facingZ < -planarSpeed * .65,
      lockedFacing,
      horizSpeed: this.superSpeedActive ? this.superSpeed.horizSpeed : this.horizVel.length(),
      maxRunSpeed: this.superSpeedActive ? this.superSpeed.getDisplaySpeedCap() : CONFIG.player.sprintSpeed * this.getMoveSpeedScale(),
      grounded: this.grounded || (this.superSpeedActive && this.superSpeed.waterActive),
      verticalVel: this.verticalVel,
      inFocus: this.inFocusAim,
      castTriggerAge: this.castTriggerAge,
      meleeAge: this.meleeAge,
      meleeKick: this.meleeKick,
      hitAge: this.hitAge,
      hitWeight: this.hitWeight,
      guardAge: this.guardAge,
      defeated: this.defeatedPose,
      aimPitch: this.pitch,
      castAngleRad: this.lastCastAngleRad,
      scale: this.scale,
      flight: this.flight,
      spectralDrift: this.phaseState === 'full',
      spectralStill: this.phaseState === 'embedded',
      spectralReducedMotion: this.spectralReducedMotion,
      superSpeed: this.superSpeedActive ? this.superSpeed : undefined,
      carryWeight: this.currentCarryPose,
      teleportAim: this.teleportAimActive,
      teleportTriggerAge: this.teleportTriggerAge,
      swapAim: this.swapAimActive,
      swapTriggerAge: this.swapTriggerAge,
      elementalPose: this.elementalPose,
    });

    this.syncCamera(shakePitch, shakeYaw, alpha, realDt);
  }

  private isColliderValidForSpeedSweep(col: RAPIER.Collider, heldBodyHandle?: number): boolean {
    if (col.isSensor()) return false;
    if (col.handle === this.collider.handle) return false;
    const parent = col.parent();
    if (parent) {
      if (parent.handle === this.body.handle) return false;
      if (heldBodyHandle !== undefined && parent.handle === heldBodyHandle) return false;
    }
    return true;
  }

  private sampleSurfaceKind(pos: THREE.Vector3, waterActive: boolean): PropMaterialKind | 'water' | 'grass' {
    if (waterActive) return 'water';
    const hit = this.physics.world.castRay(
      new RAPIER.Ray({ x: pos.x, y: pos.y + 0.35, z: pos.z }, { x: 0, y: -1, z: 0 }),
      0.85,
      true,
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
      undefined,
      this.collider,
      this.body
    );
    if (hit) {
      const ent = this.physics.getEntityByCollider(hit.collider);
      if (ent) return ent.kind;
    }
    if (!LEGACY_VALLEY && (inDistrictStreet(pos.x, pos.z, 1.1) || (pos.x > 2 && pos.x < 81))) return 'concrete';
    return 'grass';
  }

  private canEnterWallRunOnNormal(normal: THREE.Vector3, collider: RAPIER.Collider): boolean {
    if (!this.superSpeed.settings.wallRunEnabled) return false;
    if (this.superSpeed.wallReattachCooldown > 0) return false;
    if (this.superSpeed.carryWeightClass === 'medium' || this.superSpeed.carryWeightClass === 'heavy') return false;
    if (Math.abs(normal.y) > 0.35) return false;
    const parent = collider.parent();
    if (parent && !parent.isFixed()) return false;
    const ent = this.physics.getEntityByCollider(collider);
    if (ent && ent.assembly.max.y - ent.assembly.min.y < 1.25) return false;
    // Confirm wall has height above waist so low curbs don't become wall runs
    const chestOrigin = { x: this.currPos.x, y: this.currPos.y + 0.25, z: this.currPos.z };
    const inwardDir = { x: -normal.x, y: 0, z: -normal.z };
    const upperHit = this.physics.world.castRay(
      new RAPIER.Ray(chestOrigin, inwardDir),
      this.capsuleRadius + 0.65,
      true,
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
      undefined,
      this.collider,
      this.body
    );
    return !!upperHit;
  }

  public stepSuperSpeedMode(
    dt: number,
    heldBodyHandle?: number,
    carryBlockDir?: THREE.Vector3 | null
  ): number {
    const ss = this.superSpeed;
    const worldScale = ss.perception.step(dt);
    ss.lastSweepCount = 0;

    if (ss.perception.justEntered) {
      ss.emit('perception_enter', this.getFeetPosition(), this.getForwardVector(), 1);
    } else if (ss.perception.justExited) {
      ss.emit('perception_exit', this.getFeetPosition(), this.getForwardVector(), 1);
    }

    this.prevPos.copy(this.currPos);
    if (this.currPos.y < -15) {
      this.reset();
      return worldScale;
    }

    if (this.coyoteRemainingMs > 0) this.coyoteRemainingMs = Math.max(0, this.coyoteRemainingMs - dt * 1000);
    if (this.jumpBufferRemainingMs > 0) this.jumpBufferRemainingMs = Math.max(0, this.jumpBufferRemainingMs - dt * 1000);
    if (ss.wallReattachCooldown > 0) ss.wallReattachCooldown = Math.max(0, ss.wallReattachCooldown - dt);
    if (ss.brakeSoundCooldown > 0) ss.brakeSoundCooldown = Math.max(0, ss.brakeSoundCooldown - dt);

    let forward = 0;
    let right = 0;
    if (this.movementEnabled) {
      if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) forward += 1;
      if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) forward -= 1;
      if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) right += 1;
      if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) right -= 1;
    }

    let wishX = 0;
    let wishZ = 0;
    const hasMoveInput = forward !== 0 || right !== 0;
    if (hasMoveInput) {
      const len = Math.hypot(forward, right);
      const nf = forward / len;
      const nr = right / len;
      const sinY = Math.sin(this.yaw);
      const cosY = Math.cos(this.yaw);
      wishX = -sinY * nf + cosY * nr;
      wishZ = -cosY * nf - sinY * nr;

      if (carryBlockDir && carryBlockDir.lengthSq() > 1e-4) {
        const bx = carryBlockDir.x;
        const bz = carryBlockDir.z;
        const bLen = Math.hypot(bx, bz);
        if (bLen > 1e-4) {
          const nbx = bx / bLen;
          const nbz = bz / bLen;
          const pushDot = wishX * nbx + wishZ * nbz;
          if (pushDot > 0) {
            wishX -= nbx * pushDot;
            wishZ -= nbz * pushDot;
          }
        }
      }
    }

    const wishLen = Math.hypot(wishX, wishZ);
    if (wishLen > 1e-4) {
      wishX /= wishLen;
      wishZ /= wishLen;
    } else {
      wishX = 0;
      wishZ = 0;
    }

    const braking = this.movementEnabled && (this.keys.has('ControlLeft') || this.keys.has('ControlRight') || this.keys.has('KeyC'));
    const sprinting = !braking && this.movementEnabled && wishLen > 0.05 && (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight'));
    const prevIntent = ss.intent;
    ss.intent = braking ? 'brake' : sprinting ? 'sprint' : wishLen > 0.05 ? 'walk' : 'idle';

    const targetSpeed = braking || wishLen <= 0.05
      ? 0
      : sprinting
        ? ss.getSprintCap()
        : ss.getWalkCap();
    ss.desiredSpeed = targetSpeed;
    ss.desiredVelocity.set(wishX * targetSpeed, 0, wishZ * targetSpeed);

    const prevHorizVx = this.horizVel.x;
    const prevHorizVz = this.horizVel.z;
    const prevVertVy = this.verticalVel;
    const curHorizSpeed = this.horizVel.length();

    // 1. Update active Wall Run state
    if (ss.wallActive) {
      const carryBlocks = ss.carryWeightClass === 'medium' || ss.carryWeightClass === 'heavy';
      const invalidWallState =
        !ss.settings.wallRunEnabled ||
        braking ||
        !sprinting ||
        carryBlocks ||
        ss.wallTimeRemaining <= 0 ||
        (ss.wallMode === 'horizontal' && curHorizSpeed < CONFIG.superSpeed.wallExitSpeed);

      const probeDir = { x: -ss.wallNormal.x, y: 0, z: -ss.wallNormal.z };
      const wallProbe = invalidWallState
        ? null
        : this.physics.world.castRayAndGetNormal(
            new RAPIER.Ray(this.currPos, probeDir),
            this.capsuleRadius + 0.56,
            true,
            RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
            undefined,
            undefined,
            undefined,
            (col) => this.isColliderValidForSpeedSweep(col, heldBodyHandle)
          );

      const wallValid =
        !!wallProbe &&
        Math.abs(wallProbe.normal.y) <= 0.35 &&
        wallProbe.normal.x * ss.wallNormal.x + wallProbe.normal.z * ss.wallNormal.z >= 0.62 &&
        (!wallProbe.collider.parent() || wallProbe.collider.parent()!.isFixed());

      if (this.jumpBufferRemainingMs > 0 && wallValid) {
        // Wall jump!
        this.horizVel.x += ss.wallNormal.x * CONFIG.superSpeed.wallJumpOutSpeed;
        this.horizVel.z += ss.wallNormal.z * CONFIG.superSpeed.wallJumpOutSpeed;
        this.verticalVel = CONFIG.superSpeed.wallJumpUpSpeed;
        this.jumpBufferRemainingMs = 0;
        this.coyoteRemainingMs = 0;
        this.grounded = false;
        ss.clearWallRun(true);
        ss.emit('jump', this.getFeetPosition(), ss.wallNormal, 0.9);
      } else if (!wallValid) {
        // Check clean mantle over wall lip if climbing vertically
        if (ss.wallMode === 'vertical' && !invalidWallState) {
          const topCheckOrigin = new THREE.Vector3(
            this.currPos.x,
            this.currPos.y + this.capsuleHalfHeight + 0.45,
            this.currPos.z
          );
          const forwardIntoWall = new THREE.Vector3(-ss.wallNormal.x, 0, -ss.wallNormal.z);
          const topClear = !this.physics.world.castRay(
            new RAPIER.Ray(topCheckOrigin, forwardIntoWall),
            this.capsuleRadius + 0.75,
            true,
            RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
            undefined,
            undefined,
            undefined,
            (col) => this.isColliderValidForSpeedSweep(col, heldBodyHandle)
          );
          if (topClear) {
            const ledgePos = topCheckOrigin.clone().addScaledVector(forwardIntoWall, 0.75);
            const blockedLedge = this.physics.world.intersectionWithShape(
              ledgePos,
              upright,
              this.flightCapsule,
              RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
              undefined,
              undefined,
              undefined,
              (col) => this.isColliderValidForSpeedSweep(col, heldBodyHandle)
            );
            if (!blockedLedge) {
              this.verticalVel = 5.4;
              this.horizVel.copy(forwardIntoWall).multiplyScalar(7.5);
            }
          }
        }
        ss.clearWallRun(true);
      } else if (wallProbe) {
        ss.wallTimeRemaining = Math.max(0, ss.wallTimeRemaining - dt);
        ss.wallNormal.set(wallProbe.normal.x, 0, wallProbe.normal.z).normalize();
        ss.wallColliderHandle = wallProbe.collider.handle;
        this.grounded = false;

        if (ss.wallMode === 'horizontal') {
          const tCand = new THREE.Vector3(-ss.wallNormal.z, 0, ss.wallNormal.x);
          const sign = tCand.dot(this.horizVel) >= 0 ? 1 : -1;
          ss.wallTangent.copy(tCand).multiplyScalar(sign);
          const alongSpeed = Math.min(ss.getSprintCap(), Math.max(curHorizSpeed, ss.wallTangent.dot(this.horizVel)) + 28 * dt);
          this.horizVel.copy(ss.wallTangent).multiplyScalar(alongSpeed).addScaledVector(ss.wallNormal, -1.6);
          this.verticalVel = Math.max(-3.6, this.verticalVel + CONFIG.superSpeed.wallGravity * dt);
        } else {
          // Vertical wall run
          const climbCap = Math.min(ss.getSprintCap() * 0.68, CONFIG.superSpeed.wallVerticalSpeed);
          this.verticalVel = THREE.MathUtils.damp(this.verticalVel, climbCap, 9, dt);
          const sideT = new THREE.Vector3(-ss.wallNormal.z, 0, ss.wallNormal.x);
          const steer = sideT.x * wishX + sideT.z * wishZ;
          this.horizVel.copy(sideT).multiplyScalar(steer * 8.5).addScaledVector(ss.wallNormal, -2.0);
        }
      }
    }

    // 2. Semantic Water Run check
    const feetY = this.currPos.y - this.capsuleCenterYFromFloor;
    const terrainY = getTerrainHeight(this.currPos.x, this.currPos.z);
    const waterDepth = CONFIG.world.waterLevel - terrainY;
    const inWaterFootprint = ss.settings.waterRunEnabled && isInWaterZone(this.currPos.x, this.currPos.z) && waterDepth > 0.05;
    const nearWaterSurface = feetY >= CONFIG.world.waterLevel - 0.55 && feetY <= CONFIG.world.waterLevel + 0.48;

    if (ss.waterActive) {
      if (!inWaterFootprint || !nearWaterSurface || curHorizSpeed < CONFIG.superSpeed.waterExitSpeed || ss.wallActive || this.jumpBufferRemainingMs > 0) {
        ss.waterActive = false;
      }
    } else if (!ss.wallActive && inWaterFootprint && nearWaterSurface && curHorizSpeed >= CONFIG.superSpeed.waterEnterSpeed && this.verticalVel <= 3.5) {
      ss.waterActive = true;
      this.grounded = true;
      this.verticalVel = 0;
      ss.emit('water_splash', new THREE.Vector3(this.currPos.x, CONFIG.world.waterLevel, this.currPos.z), this.horizVel, 0.8, 'water');
    }

    // 3. Horizontal acceleration & braking when not wall-running
    if (!ss.wallActive) {
      const targetVx = wishX * targetSpeed;
      const targetVz = wishZ * targetSpeed;
      let rate: number;
      if (braking) {
        rate = CONFIG.superSpeed.brakeDecel;
        if (prevIntent !== 'brake' && curHorizSpeed > 12 && (this.grounded || ss.waterActive) && ss.brakeSoundCooldown <= 0) {
          ss.brakeSoundCooldown = 0.35;
          ss.emit('brake', this.getFeetPosition(), this.horizVel, Math.min(1, curHorizSpeed / 60), this.sampleSurfaceKind(this.getFeetPosition(), ss.waterActive));
        }
      } else if (targetSpeed < 0.05) {
        rate = this.grounded || ss.waterActive ? CONFIG.superSpeed.decel : CONFIG.superSpeed.decel * 0.25;
      } else {
        const align = curHorizSpeed > 0.5 ? (this.horizVel.x * wishX + this.horizVel.z * wishZ) / curHorizSpeed : 1;
        const speedScaling = Math.max(1, ss.getSprintCap() / 85);
        const turnCrisp = ss.perception.isActiveOrEntering() ? 1.25 : 1;
        const baseAccel = sprinting ? CONFIG.superSpeed.accel * speedScaling : CONFIG.superSpeed.walkAccel * turnCrisp;
        const turnBoost = curHorizSpeed > 7 && align < 0.78
          ? THREE.MathUtils.lerp(baseAccel, CONFIG.superSpeed.turnAccel * speedScaling * turnCrisp, THREE.MathUtils.clamp((0.78 - align) / 1.4, 0, 1))
          : baseAccel;
        const carryScale = ss.carryWeightClass === 'medium' || ss.carryWeightClass === 'heavy' ? 0.8 : 1;
        rate = turnBoost * carryScale * (this.grounded || ss.waterActive ? 1 : CONFIG.superSpeed.airControl);
      }

      const maxDelta = rate * dt;
      const dvx = targetVx - this.horizVel.x;
      const dvz = targetVz - this.horizVel.z;
      const dvLen = Math.hypot(dvx, dvz);
      if (dvLen <= maxDelta) {
        this.horizVel.x = targetVx;
        this.horizVel.z = targetVz;
      } else if (dvLen > 1e-6) {
        this.horizVel.x += (dvx / dvLen) * maxDelta;
        this.horizVel.z += (dvz / dvLen) * maxDelta;
      }

      // Momentum jump
      if (this.movementEnabled && this.jumpBufferRemainingMs > 0 && (this.grounded || this.coyoteRemainingMs > 0 || ss.waterActive)) {
        const jumpBoost = THREE.MathUtils.smoothstep(this.horizVel.length(), 12, 60) * CONFIG.superSpeed.momentumJumpBoost;
        this.verticalVel = CONFIG.player.jumpSpeed + jumpBoost;
        this.grounded = false;
        ss.waterActive = false;
        this.coyoteRemainingMs = 0;
        this.jumpBufferRemainingMs = 0;
        ss.emit('jump', this.getFeetPosition(), this.horizVel, THREE.MathUtils.clamp(this.horizVel.length() / 55, 0.2, 1));
      }

      if (ss.waterActive) {
        const desiredY = CONFIG.world.waterLevel + this.capsuleCenterYFromFloor;
        this.verticalVel = THREE.MathUtils.clamp((desiredY - this.currPos.y) / dt, -3.5, 4.0);
        this.grounded = true;
      } else if (this.grounded && this.verticalVel < 0) {
        this.verticalVel = -1.6;
      } else {
        this.verticalVel += CONFIG.superSpeed.gravity * dt;
      }
    }

    // 4. Swept collision & ground/wall/impact resolution
    const wasGrounded = this.grounded;
    const speedMag = this.horizVel.length();
    const useKcc = speedMag <= 9.5 && !ss.wallActive && !ss.waterActive && this.grounded && this.verticalVel <= 0.1;

    if (useKcc) {
      this.controller.enableAutostep(0.35, 0.25, true);
      this.controller.enableSnapToGround(0.28);
      this.stepSuperSpeedKcc(dt, worldScale, heldBodyHandle);
    } else {
      this.controller.disableAutostep();
      this.controller.disableSnapToGround();
      this.sweepSuperSpeed(dt, worldScale, wasGrounded, sprinting, heldBodyHandle);
    }

    // Clamp cleanly to valley bounds
    const edge = CONFIG.world.halfSize - CONFIG.superSpeed.edgeInset;
    this.currPos.x = THREE.MathUtils.clamp(this.currPos.x, -edge, edge);
    this.currPos.z = THREE.MathUtils.clamp(this.currPos.z, -edge, edge);

    // Authoritative body sync (setTranslation + setNextKinematicTranslation so query & body match)
    this.body.setTranslation(this.currPos, true);
    this.body.setNextKinematicTranslation(this.currPos);

    // Actual resolved velocity & acceleration (bleed horizVel only on genuine blocking wall hits, not terrain seams)
    ss.resolvedVelocity.subVectors(this.currPos, this.prevPos).multiplyScalar(1 / dt);
    const resolvedHoriz = Math.hypot(ss.resolvedVelocity.x, ss.resolvedVelocity.z);
    if (!ss.wallActive && this.lastSpeedHitBlockingWall && speedMag > resolvedHoriz + 2.5) {
      // Bleed off blocked normal velocity while preserving slide velocity
      this.horizVel.set(ss.resolvedVelocity.x, 0, ss.resolvedVelocity.z);
    }
    ss.velocity.set(ss.resolvedVelocity.x, ss.resolvedVelocity.y, ss.resolvedVelocity.z);
    ss.horizSpeed = resolvedHoriz;
    ss.totalSpeed = ss.velocity.length();
    ss.acceleration.set(
      (this.horizVel.x - prevHorizVx) / dt,
      (this.verticalVel - prevVertVy) / dt,
      (this.horizVel.z - prevHorizVz) / dt
    );
    ss.supportMode = ss.wallActive
      ? 'wallRun'
      : ss.waterActive
        ? 'waterRun'
        : this.grounded
          ? 'grounded'
          : 'airborne';

    // Threshold & footstep / splash events from actual resolved movement
    const nextStage = resolvedHoriz >= 50 ? 2 : resolvedHoriz >= 28 ? 1 : 0;
    if (nextStage > ss.thresholdStage) {
      ss.emit('threshold', this.getFeetPosition(), ss.velocity, nextStage === 2 ? 1.0 : 0.6);
    }
    ss.thresholdStage = nextStage;

    const stepDist = resolvedHoriz * dt;
    if (ss.waterActive && resolvedHoriz > 5) {
      ss.waterStepDist += stepDist;
      if (ss.waterStepDist >= 1.35) {
        ss.waterStepDist = 0;
        ss.emit('water_splash', new THREE.Vector3(this.currPos.x, CONFIG.world.waterLevel, this.currPos.z), ss.velocity, THREE.MathUtils.clamp(resolvedHoriz / 48, 0.25, 1), 'water');
      }
    } else if (ss.wallActive && ss.totalSpeed > 5) {
      ss.stepCycleDist += ss.totalSpeed * dt;
      if (ss.stepCycleDist >= 1.55) {
        ss.stepCycleDist = 0;
        ss.emit('wall_step', this.currPos.clone().addScaledVector(ss.wallNormal, -this.capsuleRadius), ss.velocity, 0.7, 'concrete');
      }
    } else if (this.grounded && resolvedHoriz > 1.0) {
      ss.stepCycleDist += stepDist;
      const stride = THREE.MathUtils.lerp(1.05, 2.35, THREE.MathUtils.smoothstep(resolvedHoriz, 4.5, 55));
      if (ss.stepCycleDist >= stride) {
        ss.stepCycleDist = 0;
        const feetPos = this.getFeetPosition();
        ss.emit('footstep', feetPos, ss.velocity, THREE.MathUtils.clamp(resolvedHoriz / 45, 0.15, 1), this.sampleSurfaceKind(feetPos, false));
      }
    }

    // Facing: 1P or carrying keeps camera yaw; 3P free movement faces actual travel direction!
    if (this.viewMode === 'first' || this.currentCarryPose !== 'none') {
      const turn = this.yaw - this.characterFacingYaw;
      this.characterFacingYaw += Math.atan2(Math.sin(turn), Math.cos(turn)) * (1 - Math.exp(-dt * 18));
    } else if (resolvedHoriz > 0.65) {
      const targetFace = Math.atan2(-ss.resolvedVelocity.x, -ss.resolvedVelocity.z);
      const turn = targetFace - this.characterFacingYaw;
      this.characterFacingYaw += Math.atan2(Math.sin(turn), Math.cos(turn)) * (1 - Math.exp(-dt * 15));
    }

    if (resolvedHoriz > 0.4 && this.grounded && !ss.wallActive && this.movementEnabled) {
      this.bobTimer += dt * CONFIG.player.headBobFreq * THREE.MathUtils.clamp(resolvedHoriz / 6, 1, 1.8);
    } else {
      this.bobTimer = 0;
    }

    return worldScale;
  }

  private stepSuperSpeedKcc(dt: number, worldScale: number, heldBodyHandle?: number): void {
    const desiredTranslation = {
      x: this.horizVel.x * dt,
      y: this.verticalVel * dt,
      z: this.horizVel.z * dt,
    };
    const wasGrounded = this.grounded;
    this.controller.computeColliderMovement(
      this.collider,
      desiredTranslation,
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
      undefined,
      (col) => this.isColliderValidForSpeedSweep(col, heldBodyHandle)
    );
    const corrected = this.controller.computedMovement();
    this.grounded = this.controller.computedGrounded();

    const tick = ++this.superSpeedTick;
    const separatedBefore = tick - CONFIG.impact.contactSeparationTicks;
    for (const [key, seen] of this.recentSpeedContacts) {
      if (seen < separatedBefore) this.recentSpeedContacts.delete(key);
    }

    const numHits = this.controller.numComputedCollisions();
    for (let i = 0; i < numHits; i++) {
      const c = this.controller.computedCollision(i);
      if (!c?.collider) continue;
      const body = c.collider.parent();
      if (!body || !body.isDynamic()) continue;
      const key = this.physics.getImpactTargetKey(c.collider);
      const fresh = this.recentSpeedContacts.get(key) === undefined;
      this.recentSpeedContacts.set(key, tick);
      const normal = new THREE.Vector3(c.normal1.x, c.normal1.y, c.normal1.z).normalize();
      const contact = new THREE.Vector3(c.witness1.x, c.witness1.y, c.witness1.z);
      const vel = new THREE.Vector3(this.horizVel.x, this.verticalVel, this.horizVel.z);
      const targetVel = velocityAtPoint(body, contact).multiplyScalar(worldScale);
      const res = this.physics.resolveImpact({
        source: 'speed',
        collider: c.collider,
        position: contact,
        normal,
        velocity: vel,
        sourceMass: CONFIG.impact.flightMass,
        radius: this.capsuleRadius,
        fresh,
        allowFracture: false,
        targetVelocity: targetVel,
      });
      this.superSpeed.lastImpactLabel = res.outcome;
    }

    if (wasGrounded && !this.grounded && this.verticalVel <= 0) {
      this.coyoteRemainingMs = CONFIG.player.coyoteMs;
    }
    if (this.grounded && this.verticalVel < 0) {
      this.verticalVel = 0;
    }
    this.currPos.x += corrected.x;
    this.currPos.y += corrected.y;
    this.currPos.z += corrected.z;
    this.superSpeed.lastSweepCount = 1;
  }

  private tryStepUpSpeed(
    movement: THREE.Vector3,
    remaining: number,
    dt: number,
    heldBodyHandle?: number
  ): { stepped: boolean; usedTime: number } {
    const horizLen = Math.hypot(movement.x, movement.z);
    if (horizLen < 0.8) return { stepped: false, usedTime: 0 };

    const maxStep = 0.44;
    const speedSkin = 0.006;
    const dx = movement.x / horizLen;
    const dz = movement.z / horizLen;
    const probeStart = new THREE.Vector3(this.currPos.x, this.currPos.y + maxStep, this.currPos.z);

    if (
      this.physics.world.intersectionWithShape(
        probeStart,
        upright,
        this.flightCapsule,
        RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
        undefined,
        undefined,
        undefined,
        (col) => this.isColliderValidForSpeedSweep(col, heldBodyHandle)
      )
    ) {
      return { stepped: false, usedTime: 0 };
    }

    const desiredFwd = Math.min(0.45, Math.max(0.24, horizLen * Math.max(remaining, dt * 0.25)));
    const fwdHit = this.physics.world.castShape(
      probeStart,
      upright,
      { x: dx, y: 0, z: dz },
      this.flightCapsule,
      speedSkin,
      desiredFwd,
      false,
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
      undefined,
      undefined,
      undefined,
      (col) => this.isColliderValidForSpeedSweep(col, heldBodyHandle)
    );
    const fwdDist = fwdHit ? Math.max(0, fwdHit.time_of_impact - 0.01) : desiredFwd;
    if (fwdDist < 0.14) return { stepped: false, usedTime: 0 };

    const stepTop = new THREE.Vector3(probeStart.x + dx * fwdDist, probeStart.y, probeStart.z + dz * fwdDist);
    const downHit = this.physics.world.castShape(
      stepTop,
      upright,
      { x: 0, y: -1, z: 0 },
      this.flightCapsule,
      speedSkin,
      maxStep + 0.14,
      false,
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
      undefined,
      undefined,
      undefined,
      (col) => this.isColliderValidForSpeedSweep(col, heldBodyHandle)
    );
    if (!downHit || downHit.normal1.y < 0.67) return { stepped: false, usedTime: 0 };

    const liftedY = stepTop.y - Math.max(0, downHit.time_of_impact - speedSkin) + 0.008;
    const rise = liftedY - this.currPos.y;
    if (rise < -0.06 || rise > maxStep + 0.02) return { stepped: false, usedTime: 0 };

    const targetPos = new THREE.Vector3(stepTop.x, liftedY, stepTop.z);
    if (
      this.physics.world.intersectionWithShape(
        targetPos,
        upright,
        this.flightCapsule,
        RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
        undefined,
        undefined,
        undefined,
        (col) => this.isColliderValidForSpeedSweep(col, heldBodyHandle)
      )
    ) {
      return { stepped: false, usedTime: 0 };
    }

    this.currPos.copy(targetPos);
    if (this.verticalVel < 0) this.verticalVel = 0;
    if (movement.y < 0) movement.y = 0;
    return { stepped: true, usedTime: Math.min(remaining, fwdDist / horizLen) };
  }

  private sweepSuperSpeed(
    dt: number,
    worldScale: number,
    wasGrounded: boolean,
    sprinting: boolean,
    heldBodyHandle?: number
  ): void {
    const ss = this.superSpeed;
    const movement = this.speedSweepVel.set(this.horizVel.x, this.verticalVel, this.horizVel.z);
    const speedSkin = 0.006;
    const tick = ++this.superSpeedTick;
    this.lastSpeedHitBlockingWall = false;
    const separatedBefore = tick - CONFIG.impact.contactSeparationTicks;
    for (const [key, seen] of this.recentSpeedContacts) {
      if (seen < separatedBefore) this.recentSpeedContacts.delete(key);
    }

    // Proactive side wall-run check when sprinting right beside a tall wall
    if (
      ss.settings.wallRunEnabled &&
      !ss.wallActive &&
      !ss.waterActive &&
      sprinting &&
      this.horizVel.length() >= CONFIG.superSpeed.wallEnterSpeed &&
      ss.wallReattachCooldown <= 0 &&
      ss.carryWeightClass !== 'medium' &&
      ss.carryWeightClass !== 'heavy'
    ) {
      const dir = this.horizVel.clone().normalize();
      const rightDir = new THREE.Vector3(-dir.z, 0, dir.x);
      for (const side of [-1, 1] as const) {
        const probeDir = { x: rightDir.x * side, y: 0, z: rightDir.z * side };
        const hit = this.physics.world.castRayAndGetNormal(
          new RAPIER.Ray(this.currPos, probeDir),
          this.capsuleRadius + 0.26,
          true,
          RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
          undefined,
          undefined,
          undefined,
          (col) => this.isColliderValidForSpeedSweep(col, heldBodyHandle)
        );
        if (hit && this.canEnterWallRunOnNormal(new THREE.Vector3(hit.normal.x, hit.normal.y, hit.normal.z), hit.collider)) {
          ss.wallActive = true;
          ss.wallMode = 'horizontal';
          ss.wallSide = side;
          ss.wallNormal.set(hit.normal.x, 0, hit.normal.z).normalize();
          ss.wallColliderHandle = hit.collider.handle;
          ss.wallTimeRemaining = CONFIG.superSpeed.wallMaxDurationSec;
          this.grounded = false;
          this.verticalVel = Math.max(this.verticalVel, 1.5);
          break;
        }
      }
    }

    let landedOnSurface = false;
    let remaining = dt;
    const plowedDynamicHandles = new Set<number>();

    for (let i = 0; i < CONFIG.impact.sweepContacts + 2 && remaining > 0.00003 && movement.lengthSq() > 0.0001; i++) {
      ss.lastSweepCount++;
      const hit = this.physics.world.castShape(
        this.currPos,
        upright,
        movement,
        this.flightCapsule,
        speedSkin,
        remaining,
        false,
        RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
        undefined,
        undefined,
        undefined,
        (col) => {
          if (!this.isColliderValidForSpeedSweep(col, heldBodyHandle)) return false;
          const p = col.parent();
          return !p || !plowedDynamicHandles.has(p.handle);
        }
      );

      if (!hit) {
        this.currPos.addScaledVector(movement, remaining);
        remaining = 0;
        break;
      }

      const time = THREE.MathUtils.clamp(hit.time_of_impact, 0, remaining);
      this.currPos.addScaledVector(movement, time);
      remaining -= time;

      const normal = this.contactNormal.copy(hit.normal1).normalize();
      const inward = Math.max(0, -movement.dot(normal));

      // Tangent skin graze: separate slightly past skin and KEEP sweeping remaining frame time!
      if (inward < 0.01) {
        if (normal.y >= 0.67) landedOnSurface = true;
        if (inward > 0) movement.addScaledVector(normal, inward);
        if (time <= 0.0001) this.currPos.addScaledVector(normal, 0.008);
        continue;
      }

      const key = this.physics.getImpactTargetKey(hit.collider);
      const previous = this.recentSpeedContacts.get(key);
      const fresh = previous === undefined;
      this.recentSpeedContacts.set(key, tick);

      // Walkable floor / slope / bridge deck (always apply even on repeated hits against same terrain chunk collider)
      if (normal.y >= 0.67) {
        landedOnSurface = true;
        if (!wasGrounded && inward > 10 && fresh) {
          ss.emit('land', this.getFeetPosition(), normal, THREE.MathUtils.clamp(inward / 28, 0.2, 1), this.sampleSurfaceKind(this.getFeetPosition(), false));
        }
        const prevHorizLen = Math.hypot(movement.x, movement.z);
        movement.addScaledVector(normal, inward);
        // Preserve horizontal running momentum smoothly over terrain triangles & gentle hills
        if (prevHorizLen > 1 && this.verticalVel >= -12) {
          const newHorizLen = Math.hypot(movement.x, movement.z);
          if (newHorizLen > 0.5 && newHorizLen < prevHorizLen) {
            const scale = Math.min(1.42, prevHorizLen / newHorizLen);
            movement.x *= scale;
            movement.y *= scale;
            movement.z *= scale;
          }
        }
        if (this.verticalVel < 0) this.verticalVel = 0;
        if (time <= 0.0001) this.currPos.addScaledVector(normal, 0.008);
        continue;
      }

      // Smoothly step over low curbs, terrain chunk seams, bridge lips & thresholds <= 0.44m
      const feetKneeLimit = this.currPos.y - this.capsuleHalfHeight + 0.16;
      if (!ss.wallActive && !ss.waterActive && hit.witness1.y <= feetKneeLimit) {
        const step = this.tryStepUpSpeed(movement, remaining, dt, heldBodyHandle);
        if (step.stepped) {
          remaining -= step.usedTime;
          landedOnSurface = true;
          continue;
        }
      }

      // Steep obstacle: check intentional Wall Run entry BEFORE smashing
      const speedNow = movement.length();
      const grazingWall = inward / Math.max(1, speedNow) < 0.66;
      const verticalIntent = this.pitch > 0.45 || this.keys.has('Space');
      if (
        sprinting &&
        speedNow >= CONFIG.superSpeed.wallEnterSpeed &&
        !ss.wallActive &&
        !ss.waterActive &&
        (grazingWall || verticalIntent) &&
        this.canEnterWallRunOnNormal(normal, hit.collider)
      ) {
        ss.wallActive = true;
        ss.wallMode = grazingWall ? 'horizontal' : 'vertical';
        const rightOfVel = new THREE.Vector3(-movement.z, 0, movement.x);
        ss.wallSide = ss.wallMode === 'horizontal' ? (rightOfVel.dot(normal) < 0 ? 1 : -1) : 0;
        ss.wallNormal.set(normal.x, 0, normal.z).normalize();
        ss.wallColliderHandle = hit.collider.handle;
        ss.wallTimeRemaining = CONFIG.superSpeed.wallMaxDurationSec;
        this.grounded = false;
        movement.addScaledVector(normal, inward);
        if (ss.wallMode === 'vertical') {
          movement.y = Math.max(movement.y, CONFIG.superSpeed.wallVerticalSpeed * 0.75);
          this.verticalVel = movement.y;
        }
        continue;
      }

      if (previous === tick) {
        this.lastSpeedHitBlockingWall = true;
        movement.addScaledVector(normal, inward);
        if (time <= 0.0001) this.currPos.addScaledVector(normal, 0.008);
        continue;
      }

      // Resolve physical impact (pushes dynamic props, fractures weak walls when fast, blocks intact walls)
      const contact = this.speedContactPoint.copy(hit.witness1);
      const hitBody = hit.collider.parent();
      const isHitDynamic = hitBody?.isDynamic() ?? false;
      const targetVel = velocityAtPoint(hitBody, contact).multiplyScalar(worldScale);
      const result = this.physics.resolveImpact({
        source: 'speed',
        collider: hit.collider,
        position: contact,
        normal,
        velocity: movement,
        sourceMass: CONFIG.impact.flightMass,
        radius: this.capsuleRadius,
        fresh,
        allowFracture: ss.settings.impactDestruction && !ss.wallActive,
        center: this.currPos,
        capsuleHalfHeight: this.capsuleHalfHeight,
        targetVelocity: targetVel,
      });
      ss.lastImpactLabel = result.outcome;

      const absorbed = Math.max(0, inward - result.remainingSpeed);
      const plowLightDynamic =
        isHitDynamic &&
        hitBody !== null &&
        !result.through &&
        worldScale < 0.6 &&
        inward >= 12 &&
        hitBody.mass() <= 10.0 &&
        result.remainingSpeed >= inward * 0.4;

      if (!isHitDynamic || (!result.through && !plowLightDynamic && result.remainingSpeed < inward * 0.55)) {
        this.lastSpeedHitBlockingWall = true;
      }

      if (plowLightDynamic && hitBody) {
        plowedDynamicHandles.add(hitBody.handle);
        movement.addScaledVector(normal, absorbed * 0.45);
        continue;
      }

      this.horizVel.x += normal.x * absorbed;
      this.horizVel.z += normal.z * absorbed;
      this.verticalVel += normal.y * absorbed;

      if (result.through) {
        movement.addScaledVector(normal, absorbed);
        continue;
      }

      if (normal.y < -0.35 && this.verticalVel > 0) {
        this.verticalVel = 0;
      }
      movement.addScaledVector(normal, inward);
      if (time <= 0.0001) this.currPos.addScaledVector(normal, 0.008);
    }

    this.grounded = landedOnSurface || ss.waterActive;

    // Ground follow snap on downhill slopes & crests when running fast
    if (wasGrounded && !this.grounded && !ss.wallActive && !ss.waterActive && this.verticalVel <= 0) {
      const snapDist = THREE.MathUtils.clamp(0.45 + this.horizVel.length() * dt * 0.85, 0.45, 1.25);
      const snapHit = this.physics.world.castShape(
        this.currPos,
        upright,
        { x: 0, y: -1, z: 0 },
        this.flightCapsule,
        speedSkin,
        snapDist,
        false,
        RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
        undefined,
        undefined,
        undefined,
        (col) => this.isColliderValidForSpeedSweep(col, heldBodyHandle)
      );
      if (snapHit && snapHit.normal1.y >= 0.67) {
        this.currPos.y -= Math.max(0, snapHit.time_of_impact - speedSkin);
        this.grounded = true;
        this.verticalVel = 0;
      }
    }

    if (wasGrounded && !this.grounded && !ss.wallActive && this.verticalVel <= 0) {
      this.coyoteRemainingMs = CONFIG.player.coyoteMs;
    }
  }
  public stepFlightMode = (dt: number): void => {
    if (!this.flight.active) {
      this.stepFixed(dt);
      this.flight.trackGround(dt, this.getFeetPosition(), this.grounded, this.horizVel, this.verticalVel);
      return;
    }

    this.prevPos.copy(this.currPos);
    const feet = this.getFeetPosition();
    const down = this.keys.has('ControlLeft') || this.keys.has('ControlRight') || this.keys.has('KeyC');
    const forward = Number(this.keys.has('KeyW') || this.keys.has('ArrowUp'))
      - Number(this.keys.has('KeyS') || this.keys.has('ArrowDown'));
    const right = Number(this.keys.has('KeyD') || this.keys.has('ArrowRight'))
      - Number(this.keys.has('KeyA') || this.keys.has('ArrowLeft'));
    const vertical = Number(this.keys.has('Space')) - Number(down);
    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    const horizontalForward = forward * (vertical === 0 ? Math.cos(this.pitch) : 1);
    const lift = vertical === 0 ? forward * Math.sin(this.pitch) : vertical;
    this.flightInput.set(-sin * horizontalForward + cos * right, lift, -cos * horizontalForward - sin * right);
    if (!this.movementEnabled) this.flightInput.set(0, 0, 0);
    const brake = this.movementEnabled && this.keys.has('KeyX');
    const boost = !brake && this.flightInput.lengthSq() > 0
      && (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight'));
    const ground = vertical < 0 && !boost && !brake
      ? this.physics.world.castRay(new RAPIER.Ray(feet, { x: 0, y: -1, z: 0 }), 4, true,
        RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, this.collider, this.body)
      : null;
    this.flight.accelerate(dt, feet, this.flightInput, boost, brake, vertical, ground?.timeOfImpact);
    const landed = this.sweepFlight(dt, vertical < 0 && !brake);
    this.body.setNextKinematicTranslation(this.currPos);
    this.flight.finishStep(dt);
    if (landed) this.exitFlight(true);

    const motion = this.flight.velocity;
    const targetYaw = Math.hypot(motion.x, motion.z) > 2
      ? Math.atan2(-motion.x, -motion.z) : this.characterFacingYaw;
    const turn = targetYaw - this.characterFacingYaw;
    this.characterFacingYaw += Math.atan2(Math.sin(turn), Math.cos(turn)) * (1 - Math.exp(-dt * 11));
  };

  private sweepFlight(dt: number, descending: boolean): boolean {
    this.currPos.copy(this.body.translation());
    const movement = this.flightSweepVelocity.copy(this.flight.velocity);
    const tick = ++this.flightTick;
    const separatedBefore = tick - CONFIG.impact.contactSeparationTicks;
    for (const [key, seen] of this.recentFlightContacts) {
      if (seen < separatedBefore) this.recentFlightContacts.delete(key);
    }

    let remaining = dt;
    const tangentContacts = this.flightTangencies;
    tangentContacts.clear();
    for (let i = 0; i < CONFIG.impact.sweepContacts && remaining > 0.00003 && movement.lengthSq() > 0.0001; i++) {
      const hit = this.physics.world.castShape(
        this.currPos, upright, movement, this.flightCapsule, flightSkin, remaining, false,
        RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, this.collider, this.body,
        (collider) => !tangentContacts.has(collider.handle)
      );
      if (!hit) {
        this.currPos.addScaledVector(movement, remaining);
        return false;
      }

      const time = THREE.MathUtils.clamp(hit.time_of_impact, 0, remaining);
      this.currPos.addScaledVector(movement, time);
      remaining -= time;
      const normal = this.contactNormal.copy(hit.normal1).normalize();
      const inward = Math.max(0, -movement.dot(normal));
      const key = this.physics.getImpactTargetKey(hit.collider);
      const previous = this.recentFlightContacts.get(key);
      const fresh = previous === undefined;
      const contact = this.flightContactPoint.copy(hit.witness1);
      const touchdown = descending && normal.y > 0.68 && movement.y < -0.15;
      if (previous === tick || inward < 0.001) {
        // A compound or near-tangent contact can return the same obstacle again at zero TOI.
        movement.addScaledVector(normal, inward);
        tangentContacts.add(hit.collider.handle);
        continue;
      }
      this.recentFlightContacts.set(key, tick);

      const body = hit.collider.parent();
      const destruction = this.flightDestruction();
      const result = this.physics.resolveImpact({
        source: touchdown ? 'landing' : 'flight',
        collider: hit.collider, position: contact, normal, velocity: movement,
        sourceMass: CONFIG.impact.flightMass * THREE.MathUtils.clamp(this.scale ** 3, .25, 8), radius: this.capsuleRadius, fresh,
        allowFracture: destruction > 0, destructionScale: destruction,
        center: this.currPos, capsuleHalfHeight: this.capsuleHalfHeight,
      });
      const absorbed = Math.max(0, inward - result.remainingSpeed);
      this.flight.velocity.addScaledVector(normal, absorbed);
      if (fresh && absorbed > 12) this.onFlightCollision?.(absorbed, result.speed);
      if (fresh && (result.outcome === 'fracture' || result.speed >= 22)) {
        this.flight.braceForImpact(result.strength);
      }
      if (fresh && normal.y > 0.68 && movement.y < -0.15 && result.speed >= CONFIG.flight.impactSpeed) {
        const excludedBody = result.outcome === 'fracture' ? null : body;
        this.physics.applyLandingPressure(contact, result.strength, excludedBody);
      }

      // Always sweep the remaining path against the updated world, including new debris.
      // A moving prop can yield on the next physics step, so keep the unspent player velocity.
      if (result.through) {
        movement.addScaledVector(normal, absorbed);
        continue;
      }
      if (normal.y < -0.35 && movement.y > 0) this.flight.stopLift();
      if (touchdown) {
        this.flight.emit('landing', contact, normal, THREE.MathUtils.clamp(result.speed / 38, 0.12, 1), result.kind);
        this.flight.velocity.multiplyScalar(result.speed >= CONFIG.flight.impactSpeed ? 0.22 : 0.34);
        return true;
      }
      movement.addScaledVector(normal, inward);
    }
    return false;
  }

  public stepNormalTick = (dt: number, limitTravel?: (travel: RAPIER.Vector, dt: number) => void): void => {
    this.stepFixed(dt, limitTravel);
  };

  public stepStoppedTime(dt: number): void {
    this.controller.setApplyImpulsesToDynamicBodies(false);
    try {
      this.stepFixed(dt);
      this.body.setTranslation(this.currPos, true);
    } finally {
      this.controller.setApplyImpulsesToDynamicBodies(true);
    }
  }

  public stepFullPhase(dt: number, settings: PhaseSettings): void {
    const forward = Number(this.hasKey('KeyW') || this.hasKey('ArrowUp')) - Number(this.hasKey('KeyS') || this.hasKey('ArrowDown'));
    const right = Number(this.hasKey('KeyD') || this.hasKey('ArrowRight')) - Number(this.hasKey('KeyA') || this.hasKey('ArrowLeft'));
    const lift = Number(this.hasKey('Space')) - Number(this.hasKey('ControlLeft') || this.hasKey('ControlRight'));
    const sprint = this.hasKey('ShiftLeft') || this.hasKey('ShiftRight');
    const scale = this.currentCarryPose === 'light' ? CONFIG.carry.lightSpeedCapMult
      : this.currentCarryPose === 'none' ? 1 : CONFIG.carry.mediumSpeedCapMult;
    const speed = scale * (sprint ? Math.max(settings.sprint, settings.speed) : settings.speed);
    const input = this.phaseInput.set(
      -Math.sin(this.yaw) * Math.cos(this.pitch) * forward + Math.cos(this.yaw) * right,
      Math.sin(this.pitch) * forward + lift,
      -Math.cos(this.yaw) * Math.cos(this.pitch) * forward - Math.sin(this.yaw) * right
    );
    if (this.movementEnabled) input.normalize().multiplyScalar(speed);
    else input.set(0, 0, 0);
    this.phaseVelocity.add(this.phaseTarget.copy(input).sub(this.phaseVelocity).clampLength(0, dt * (input.lengthSq() ? 35 : 45)));
    this.prevPos.copy(this.currPos);
    const target = this.phaseTarget.copy(this.currPos).addScaledVector(this.phaseVelocity, dt);
    this.phaseBoundary = '';
    if (Math.abs(target.x) > phaseEdge || Math.abs(target.z) > phaseEdge) {
      this.phaseBoundary = 'World boundary';
      if (Math.abs(target.x) > phaseEdge) this.phaseVelocity.x = 0;
      if (Math.abs(target.z) > phaseEdge) this.phaseVelocity.z = 0;
      target.x = THREE.MathUtils.clamp(target.x, -phaseEdge, phaseEdge);
      target.z = THREE.MathUtils.clamp(target.z, -phaseEdge, phaseEdge);
    }
    const surface = phaseTerrainHeight(this.physics, target.x, target.z);
    const minY = surface - settings.depth + this.capsuleCenterYFromFloor;
    const maxY = surface + CONFIG.teleport.altitudeLimit;
    // A settings change may tighten bounds around an existing pose. Only block motion farther out.
    const min = Math.min(minY, this.currPos.y);
    const max = Math.max(maxY, this.currPos.y);
    if (target.y < min || target.y > max) {
      this.phaseBoundary = target.y < min ? 'Depth limit' : 'Altitude limit';
      this.phaseVelocity.y = 0;
      target.y = THREE.MathUtils.clamp(target.y, min, max);
    }
    // At the depth limit, horizontal motion may enter a shallower allowed column.
    const oldSurface = phaseTerrainHeight(this.physics, this.currPos.x, this.currPos.z);
    const depthWorsens = target.y < minY - 0.001 && surface > oldSurface && target.y - this.currPos.y < surface - oldSurface;
    const altitudeWorsens = target.y > maxY + 0.001 && surface < oldSurface && this.currPos.y - target.y < oldSurface - surface;
    if (depthWorsens || altitudeWorsens) {
      target.x = this.currPos.x;
      target.z = this.currPos.z;
      this.phaseVelocity.setX(0).setZ(0);
      this.phaseBoundary = depthWorsens ? 'Depth limit' : 'Altitude limit';
    }
    this.horizVel.copy(this.phaseVelocity).setY(0);
    this.verticalVel = this.phaseVelocity.y;
    this.characterFacingYaw = this.yaw;
    this.currPos.copy(target);
    this.body.setNextKinematicTranslation(target);
  }

  private stepSelectiveSupport(pos: RAPIER.Vector, delta: RAPIER.Vector): RAPIER.Vector {
    let x = THREE.MathUtils.clamp(pos.x + delta.x, -phaseEdge, phaseEdge);
    let z = THREE.MathUtils.clamp(pos.z + delta.z, -phaseEdge, phaseEdge);
    this.phaseBoundary = x !== pos.x + delta.x || z !== pos.z + delta.z ? 'World boundary' : '';
    const feet = pos.y - this.capsuleCenterYFromFloor;
    const fall = Math.max(0, -delta.y);
    const horizontal = Math.hypot(x - pos.x, z - pos.z);
    const rise = this.grounded && horizontal > 0.002 ? Math.min(0.41, 0.30 + horizontal * 1.08) : 0;
    let support = delta.y <= 0 ? phaseSupport(this.physics, x, z, feet, fall, rise) : undefined;
    // Walls are freely traversable. Terrain below a steep uphill face needs Full Phase.
    if ((support ?? feet + delta.y) < phaseTerrainHeight(this.physics, x, z) - 0.045) {
      x = pos.x;
      z = pos.z;
      support = delta.y <= 0 ? phaseSupport(this.physics, x, z, feet, fall, 0) : undefined;
      this.phaseBoundary = 'Steep terrain · X for Full Phase';
    }
    this.grounded = support !== undefined;
    const y = support === undefined ? Math.max(delta.y,
      phaseTerrainHeight(this.physics, x, z) - feet + 0.018) : support - feet;
    return { x: x - pos.x, y, z: z - pos.z };
  }

  private stepFixed(dt: number, limitTravel?: (travel: RAPIER.Vector, dt: number) => void): void {
    this.prevPos.copy(this.currPos);
    const pos = this.body.translation();

    if (this.phaseState === 'solid' && pos.y < -15) {
      this.reset();
      return;
    }

    if (this.coyoteRemainingMs > 0) this.coyoteRemainingMs = Math.max(0, this.coyoteRemainingMs - dt * 1000);
    if (this.jumpBufferRemainingMs > 0) {
      this.jumpBufferRemainingMs = Math.max(0, this.jumpBufferRemainingMs - dt * 1000);
    }

    let desiredDirX = 0;
    let desiredDirZ = 0;
    let targetSpeed = 0;

    if (this.movementEnabled) {
      let forward = 0;
      let right = 0;
      if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) forward += 1;
      if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) forward -= 1;
      if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) right += 1;
      if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) right -= 1;

      if (forward !== 0 || right !== 0) {
        const len = Math.hypot(forward, right);
        const nf = forward / len;
        const nr = right / len;
        targetSpeed =
          (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight')
            ? CONFIG.player.sprintSpeed
            : CONFIG.player.walkSpeed) * this.getMoveSpeedScale();

        const sinY = Math.sin(this.yaw);
        const cosY = Math.cos(this.yaw);
        desiredDirX = -sinY * nf + cosY * nr;
        desiredDirZ = -cosY * nf - sinY * nr;

        if (this.carryBlockDir && this.carryBlockDir.lengthSq() > 1e-4) {
          const bLen = Math.hypot(this.carryBlockDir.x, this.carryBlockDir.z);
          if (bLen > 1e-4) {
            const nbx = this.carryBlockDir.x / bLen;
            const nbz = this.carryBlockDir.z / bLen;
            const pushDot = desiredDirX * nbx + desiredDirZ * nbz;
            if (pushDot > 0) {
              desiredDirX -= nbx * pushDot;
              desiredDirZ -= nbz * pushDot;
              const dLen = Math.hypot(desiredDirX, desiredDirZ);
              if (dLen > 1e-4) {
                desiredDirX /= dLen;
                desiredDirZ /= dLen;
              } else {
                targetSpeed = 0;
              }
            }
            const hvDot = this.horizVel.x * nbx + this.horizVel.z * nbz;
            if (hvDot > 0) {
              this.horizVel.x -= nbx * hvDot;
              this.horizVel.z -= nbz * hvDot;
            }
          }
        }

        if (this.currentCarryPose === 'medium' || this.currentCarryPose === 'heavy') {
          targetSpeed *= CONFIG.carry.mediumSpeedCapMult;
        } else if (this.currentCarryPose === 'light') {
          targetSpeed *= CONFIG.carry.lightSpeedCapMult;
        }

        if (
          this.viewMode === 'third' &&
          !this.inFocusAim &&
          this.castAimHoldTimer <= 0 &&
          this.currentCarryPose === 'none' &&
          !this.teleportAimActive
        ) {
          const targetFaceYaw = Math.atan2(-desiredDirX, -desiredDirZ);
          let diff = targetFaceYaw - this.characterFacingYaw;
          while (diff > Math.PI) diff -= Math.PI * 2;
          while (diff < -Math.PI) diff += Math.PI * 2;
          this.characterFacingYaw += diff * (1 - Math.exp(-dt * 19));
        }
      }

      if (this.jumpBufferRemainingMs > 0 && (this.grounded || this.coyoteRemainingMs > 0)) {
        this.verticalVel = CONFIG.player.jumpSpeed * this.getJumpSpeedScale();
        this.grounded = false;
        this.coyoteRemainingMs = 0;
        this.jumpBufferRemainingMs = 0;
      }
    }

    if (
      this.viewMode === 'first' ||
      this.inFocusAim ||
      this.castAimHoldTimer > 0 ||
      this.currentCarryPose !== 'none' ||
      this.teleportAimActive ||
      (this.elementalPose && (this.elementalPose.holdBlend > 0.05 || this.elementalPose.age < 0.32))
    ) {
      this.characterFacingYaw = this.yaw;
    }

    const targetVx = desiredDirX * targetSpeed;
    const targetVz = desiredDirZ * targetSpeed;
    const rate =
      targetSpeed > 0.01
        ? CONFIG.player.groundAccel * (this.grounded ? 1 : CONFIG.player.airControl)
        : CONFIG.player.groundDecel * (this.grounded ? 1 : CONFIG.player.airControl);
    const maxDelta = rate * dt;

    const dvx = targetVx - this.horizVel.x;
    const dvz = targetVz - this.horizVel.z;
    const dvLen = Math.hypot(dvx, dvz);
    if (dvLen <= maxDelta) {
      this.horizVel.x = targetVx;
      this.horizVel.z = targetVz;
    } else if (dvLen > 1e-6) {
      this.horizVel.x += (dvx / dvLen) * maxDelta;
      this.horizVel.z += (dvz / dvLen) * maxDelta;
    }

    if (this.grounded && this.verticalVel < 0) {
      this.verticalVel = -1.6;
    } else {
      this.verticalVel += CONFIG.player.gravity * dt;
    }

    const desiredTranslation = {
      x: this.horizVel.x * dt,
      y: this.verticalVel * dt,
      z: this.horizVel.z * dt,
    };
    limitTravel?.(desiredTranslation, dt);

    const wasGrounded = this.grounded;
    let corrected: RAPIER.Vector;
    if (this.phaseState === 'selective') {
      corrected = this.stepSelectiveSupport(pos, desiredTranslation);
    } else {
      this.controller.computeColliderMovement(
        this.collider,
        desiredTranslation,
        RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
        undefined,
        (col) => this.isColliderValidForSpeedSweep(col, this.heldBodyHandle) && !(this.portalHostBypassPredicate?.(col) ?? false)
      );
      corrected = this.controller.computedMovement();
      this.grounded = this.controller.computedGrounded();
    }

    if (wasGrounded && !this.grounded && this.verticalVel <= 0) {
      this.coyoteRemainingMs = CONFIG.player.coyoteMs;
    }
    const landingVelocity = !wasGrounded && this.grounded ? -this.verticalVel : 0;
    if (this.grounded && this.verticalVel < 0) {
      this.verticalVel = 0;
    }

    const nextX = pos.x + corrected.x;
    const nextY = pos.y + corrected.y;
    const nextZ = pos.z + corrected.z;
    this.body.setNextKinematicTranslation({ x: nextX, y: nextY, z: nextZ });
    this.currPos.set(nextX, nextY, nextZ);

    if (this.grounded && this.phaseState === 'solid') {
      const traveled = Math.hypot(corrected.x, corrected.z);
      this.stepDistance = traveled > .003 ? this.stepDistance + traveled : 0;
      const normSpeed = targetSpeed / Math.max(0.25, this.getMoveSpeedScale());
      const stride = THREE.MathUtils.lerp(1.26, 2.15, THREE.MathUtils.smoothstep(normSpeed, 4, 8)) * this.scale;
      if (landingVelocity > 2.55 || this.stepDistance >= stride) {
        const position = new THREE.Vector3(nextX, nextY - this.capsuleCenterYFromFloor, nextZ);
        const surface = this.sampleSurfaceKind(position, false);
        this.groundContacts.push({ position, surface: surface === 'water' ? 'concrete' : surface,
          landing: landingVelocity > 2.55, landingSpeed: landingVelocity,
          strength: landingVelocity > 2.55 ? THREE.MathUtils.clamp(landingVelocity / 13.5, .16, 1) : Math.min(.75, targetSpeed / 9) });
        this.stepDistance = 0;
      }
    } else this.stepDistance = 0;

    const hSpeed = this.horizVel.length();
    if (hSpeed > 0.4 && this.grounded && this.movementEnabled) {
      const sprint = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
      this.bobTimer += dt * CONFIG.player.headBobFreq * (sprint ? 1.25 : 1.0);
    } else {
      this.bobTimer = 0;
    }
  }

  public syncCamera(shakePitch = 0, shakeYaw = 0, alpha = 1, realDt = 1 / 60): void {
    const ix = THREE.MathUtils.lerp(this.prevPos.x, this.currPos.x, alpha);
    const iy = THREE.MathUtils.lerp(this.prevPos.y, this.currPos.y, alpha);
    const iz = THREE.MathUtils.lerp(this.prevPos.z, this.currPos.z, alpha);

    const feetY = iy - this.capsuleCenterYFromFloor;
    this.character.root.position.set(ix, feetY, iz);
    // Character rigs face +Z locally. The camera faces -Z at a yaw of zero.
    this.character.root.rotation.y = this.characterFacingYaw + Math.PI;
    this.character.root.visible = this.viewMode === 'third';

    const effectiveYaw = this.yaw + shakeYaw * this.cameraMotion;
    const effectivePitch = this.pitch + shakePitch * this.cameraMotion;
    if (Math.abs(this.portalRollImpulse) > 1e-4) {
      this.portalRollImpulse = THREE.MathUtils.damp(this.portalRollImpulse, 0, 8.5, realDt);
    } else {
      this.portalRollImpulse = 0;
    }
    const targetRoll =
      (this.superSpeedActive && !this.superSpeedReducedFx && this.superSpeed.wallActive && this.superSpeed.wallMode === 'horizontal'
        ? this.superSpeed.wallSide * 0.072
        : 0) + this.portalRollImpulse;
    this.currentCamRoll = THREE.MathUtils.damp(this.currentCamRoll, targetRoll, 11, realDt);
    this.camera.rotation.order = 'YXZ';
    this.camera.rotation.y = effectiveYaw;
    this.camera.rotation.x = effectivePitch;
    this.camera.rotation.z = this.currentCamRoll * this.cameraMotion;

    if (this.viewMode === 'first') {
      const bobOffset =
        this.bobTimer > 0 ? Math.sin(this.bobTimer) * CONFIG.player.headBobAmp * this.cameraMotion * Math.min(2.0, this.scale) : 0;
      this.camera.position.set(ix, iy + this.eyeOffsetFromCapsuleCenter + bobOffset, iz);
      return;
    }

    // Third-person orbit camera with responsive Rapier obstruction clamping
    const pivot = new THREE.Vector3(ix, feetY + CONFIG.player.thirdPersonPivotHeight * this.scale, iz);
    const rightVec = new THREE.Vector3(Math.cos(effectiveYaw), 0, -Math.sin(effectiveYaw));
    pivot.addScaledVector(rightVec, CONFIG.player.thirdPersonShoulderOffset * this.scale);

    const lookBack = new THREE.Vector3(0, 0, 1).applyEuler(
      new THREE.Euler(effectivePitch, effectiveYaw, 0, 'YXZ')
    );

    const flightSpeed = this.flight.active ? this.flight.speed : 0;
    const cruise = Math.min(1, flightSpeed / CONFIG.flight.cruiseSpeed);
    const boost = THREE.MathUtils.clamp((flightSpeed - CONFIG.flight.cruiseSpeed)
      / (CONFIG.flight.boostSpeed - CONFIG.flight.cruiseSpeed), 0, 1);
    const flightPull = THREE.MathUtils.lerp(CONFIG.flight.cruisePullback * cruise, CONFIG.flight.boostPullback, boost);
    const speedPull = this.superSpeedActive && !this.superSpeedReducedFx
      ? THREE.MathUtils.smoothstep(this.superSpeed.horizSpeed, 8, this.superSpeed.settings.maxSprintSpeed) * CONFIG.superSpeed.maxPullback
      : 0;
    const pullback = Math.max(flightPull, speedPull) * this.cameraMotion;
    this.cameraPullback = THREE.MathUtils.damp(this.cameraPullback, pullback, 5, realDt);
    const desiredDist = this.orbitDist * this.getCameraScaleOrbitMultiplier() + this.cameraPullback;
    if (this.phaseState !== 'solid') {
      this.cameraShoulderFraction = 1;
      let phaseDistance = desiredDist;
      if (this.phaseState === 'selective') {
        const terrain = this.physics.world.castRay(new RAPIER.Ray(pivot, lookBack), desiredDist + 0.22, false,
          RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, undefined, (col) => this.physics.isTerrain(col));
        if (terrain) phaseDistance = Math.max(0.35, terrain.timeOfImpact - 0.22);
      }
      const blended = THREE.MathUtils.damp(this.currentCamDist, phaseDistance, 12, realDt);
      this.currentCamDist = Math.min(phaseDistance, blended);
      this.camera.position.copy(pivot).addScaledVector(lookBack, this.currentCamDist);
      this.camera.position.x = THREE.MathUtils.clamp(this.camera.position.x, -CONFIG.world.halfSize, CONFIG.world.halfSize);
      this.camera.position.z = THREE.MathUtils.clamp(this.camera.position.z, -CONFIG.world.halfSize, CONFIG.world.halfSize);
      return;
    }
    // Always sweep across the shoulder and around the pivot, including while stationary.
    const anchor = new THREE.Vector3(ix, pivot.y, iz);
    const toCamera = pivot.addScaledVector(lookBack, desiredDist).sub(anchor);
    const obstruction = this.physics.world.castShape(anchor, { x: 0, y: 0, z: 0, w: 1 }, toCamera,
      this.cameraProbe, 0.028, 1, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, undefined,
      (collider) => this.isColliderValidForSpeedSweep(collider, this.heldBodyHandle));
    const safeDist = desiredDist * (obstruction ? Math.max(0, obstruction.time_of_impact - .012) : 1);
    this.currentCamDist = Math.min(safeDist, THREE.MathUtils.damp(this.currentCamDist, safeDist, 13, realDt));
    this.cameraShoulderFraction = this.currentCamDist / Math.max(.01, desiredDist);
    this.camera.position.copy(anchor).addScaledVector(toCamera, this.cameraShoulderFraction);
    this.character.root.visible = this.currentCamDist > .76 * Math.min(1.5, this.scale);
  }

  public frameObserver(pivot: THREE.Vector3, viewDirection: THREE.Vector3, distance: number,
    observedCollider: RAPIER.Collider): void {
    const backwards = this.observerBack.copy(viewDirection).negate();
    const hit = this.physics.world.castShape(pivot, { x: 0, y: 0, z: 0, w: 1 }, backwards,
      this.cameraProbe, .025, distance, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
      undefined, observedCollider, this.body);
    const safeDistance = hit ? Math.max(.02, hit.time_of_impact - .05) : distance;
    this.camera.position.copy(pivot).addScaledVector(backwards, safeDistance);
    this.camera.lookAt(pivot);
  }

  private readonly observerBack = new THREE.Vector3();
}
