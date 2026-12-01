import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import type { ActorKey, ActorRegistry, DamageSource, PhysicalActor } from './actorInteractions';
import { CONFIG, PropMaterialKind } from './config';
import { ImpactContact, ImpactCue, ImpactResult, impactResistance, measureImpactThickness, velocityAtPoint } from './impact';
import { buildImpactFracture, buildSpatialCarve, ImpactFracture } from './impactFracture';
import {
  VisualAssembly,
  assemblyFromConvexPoly,
  buildGroupFromAssembly,
  checkAssemblySegmentIntersection,
  createColliderDescsForAssembly,
  disposeGroupGeometries,
  mergeObjectIntoAssembly,
  sliceVisualAssembly,
} from './meshSlicer';
import { ConvexPolyhedron } from './slicer';
import { MaterialId } from './materials';
import { EntityRef, LineageEndReason, LineageOrigin, LineageRegistry } from './lineage';
import { regionAt, RegionId } from './worldLayout';

export interface EnvironmentMaterialTags {
  surface: 'stone' | 'wood' | 'metal' | 'plaster' | 'tile' | 'ice';
  flammability: number;
  conductivity: number;
  wetnessResponse: number;
  earthSource: boolean;
}

export interface ColliderScaleSpec {
  shapeType: RAPIER.ShapeType;
  localOffset: THREE.Vector3;
  localQuat: THREE.Quaternion;
  density: number;
  baseMass: number;
  radius?: number;
  halfHeight?: number;
  halfExtents?: THREE.Vector3;
  borderRadius?: number;
  vertices?: Float32Array;
}

export interface EntityScaleState {
  scale: number;
  baselineAssembly: VisualAssembly;
  baselineDescs: ColliderScaleSpec[];
  baselineMass: number;
  massPolicy: 'density' | 'fixed';
}

export interface SliceableEntity {
  placementId?: string;
  regionId?: RegionId | null;
  environmentMaterial?: EnvironmentMaterialTags;
  id: number;
  generation: number;
  temporallyFrozen?: boolean;
  assembly: VisualAssembly;
  kind: PropMaterialKind;
  label?: string;
  mesh: THREE.Group;
  releaseRenderInstance?: () => void;
  body: RAPIER.RigidBody;
  colliders: RAPIER.Collider[];
  readonly isFragment: boolean;
  readonly isFixed: boolean;
  sleepSynced?: boolean;
  supportNodeId?: string;
  baseMinY: number;
  prevPos: THREE.Vector3;
  prevQuat: THREE.Quaternion;
  currPos: THREE.Vector3;
  currQuat: THREE.Quaternion;
  structuralIntegrity?: number;
  matterBraced?: boolean;
  impactDamage?: { center: THREE.Vector3; amount: number }[];
  impactGeneration: number;
  impactBornTick: number;
  scaleState?: EntityScaleState;
}

export interface SupportNode {
  id: string;
  anchored: boolean;
  supportSets: string[][];
  entityIds: Set<number>;
  intact: boolean;
  impactCapacity?: number;
}

export interface SlashAim {
  worldNormal: THREE.Vector3;
  worldOffset: number;
  camPos: THREE.Vector3;
  camForward: THREE.Vector3;
  castOrigin: THREE.Vector3;
  slashDir: THREE.Vector3;
  viewProjMatrix: THREE.Matrix4;
  screenAx: number;
  screenAy: number;
  screenBx: number;
  screenBy: number;
  viewportW: number;
  viewportH: number;
  maxRange: number;
  tolerancePx: number;
}

export interface TravelingSlashSpec extends SlashAim {
  slashIndex: number;
  travelSpeed: number;
  delayMs: number;
  castCounter: { newPieces: number; budgetExceeded: boolean };
  source?: DamageSource;
  output?: number;
  damage?: number;
  onLaunch?: () => void;
  onAdvance?: (distance: number, dt: number) => void;
}

interface ActiveTravelingSlash extends TravelingSlashSpec {
  delayRemainingMs: number;
  currDist: number;
  hitEntityIds: Set<number>;
  hitActorKeys: Set<ActorKey>;
  hitsSoFar: number;
  started: boolean;
}

export interface LiveHitEvent {
  kind: PropMaterialKind;
  capPoints: THREE.Vector3[];
  seamSegments: THREE.Vector3[];
  worldNormal: THREE.Vector3;
  slashDir: THREE.Vector3;
  centerPos: THREE.Vector3;
}

export interface PartialHitEvent {
  points: THREE.Vector3[];
}

export interface TravelingUpdateResult {
  hits: LiveHitEvent[];
  partialHits: PartialHitEvent[];
  collapsePositions: THREE.Vector3[];
  budgetExceeded: boolean;
  partialOnly: boolean;
}

export interface CollisionAudioCue {
  speed: number;
  position: THREE.Vector3;
  kind: PropMaterialKind;
  volume: number;
}

interface PreImpactMotion {
  velocity: RAPIER.Vector;
  angular?: RAPIER.Vector;
  center?: RAPIER.Vector;
}

function computeAssemblyWorldMinY(
  assembly: VisualAssembly,
  pos: THREE.Vector3,
  quat: THREE.Quaternion
): number {
  if (Math.abs(quat.x) < 1e-8 && Math.abs(quat.z) < 1e-8) return pos.y + assembly.min.y;
  let minY = Infinity;
  const v = new THREE.Vector3();
  for (const comp of assembly.components) {
    const p = comp.positions;
    const step = p.length > 600 ? 9 : 3;
    for (let i = 0; i < p.length; i += step) {
      v.set(p[i], p[i + 1], p[i + 2]).applyQuaternion(quat).add(pos);
      if (v.y < minY) minY = v.y;
    }
  }
  return Number.isFinite(minY) ? minY : pos.y;
}

export class PhysicsRegistry {
  public actors?: ActorRegistry;
  private worldStepSeconds = 0;

  public get simulatedSeconds(): number { return this.worldStepSeconds; }
  public stepWorldSystems?: (dt: number) => void;

  public visitActors(center: THREE.Vector3, radius: number,
    visit: (actor: PhysicalActor, direction: THREE.Vector3, falloff: number) => void,
    options?: { direction?: THREE.Vector3; cosine?: number; occlusion?: boolean; exclude?: RAPIER.Collider }): void {
    if (!this.actors) return;
    for (const actor of this.actors.inRadius(center, radius)) {
      if (actor.frozen) continue;
      const direction = actor.pos.clone().sub(center);
      const distance = direction.length();
      direction.normalize();
      if (options?.direction && direction.dot(options.direction) < (options.cosine ?? 0)) continue;
      if (options?.occlusion !== false && distance > .3 && this.world.castRay(new RAPIER.Ray(center, direction),
        distance - .20, false, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, options?.exclude, undefined,
        (collider) => collider.handle !== actor.collider.handle && !this.actors?.fromCollider(collider))) continue;
      visit(actor, direction, 1 - distance / radius);
    }
  }
  public world!: RAPIER.World;
  public eventQueue!: RAPIER.EventQueue;
  public readonly entities = new Map<number, SliceableEntity>();
  private readonly movable = new Set<SliceableEntity>();
  private fragmentCount = 0;
  public get movableEntities(): ReadonlySet<SliceableEntity> { return this.movable; }
  private colliderHandleToEntity = new Map<number, SliceableEntity>();
  private readonly terrainColliders = new WeakSet<RAPIER.Collider>();
  private readonly protectedColliders = new WeakMap<RAPIER.Collider, string>();
  private readonly transientContactFilters = new WeakMap<RAPIER.Collider, { hooks: RAPIER.ActiveHooks; users: number }>();
  private readonly phaseSupports = new WeakSet<RAPIER.Collider>();
  private readonly phaseDecks = new WeakSet<SliceableEntity>();
  private readonly phaseVisuals = new WeakMap<RAPIER.Collider, THREE.Object3D>();
  private readonly solidVolumes: { collider: RAPIER.Collider; contains: (point: RAPIER.Vector) => boolean }[] = [];
  private readonly phaseParticipants = new Set<number>();
  private supportNodes = new Map<string, SupportNode>();
  private activeSlashes: ActiveTravelingSlash[] = [];
  private nextId = 1;
  public worldGeneration = 0;
  public topologyVersion = 0;
  private timeline = 0;
  private accumulator = 0;
  private realAccumulator = 0;
  private timeScale = 1.0;
  private simulationTick = 0;
  private fracturesRemaining: number = CONFIG.impact.fracturesPerFrame;
  private impactCues: ImpactCue[] = [];
  private readonly preImpactMotions = new Map<number, PreImpactMotion>();
  private readonly actorImpactTicks = new Map<string, number>();
  private heldEntityId: number | null = null;
  private physicsHooks?: RAPIER.PhysicsHooks;
  private stepPortalBefore?: (dt: number) => void;
  private stepPortalAfter?: (dt: number) => void;
  private entityRemovedListeners = new Set<(entityId: number, reason: LineageEndReason) => void>();
  private entitySplitListeners = new Set<(parent: SliceableEntity, children: SliceableEntity[], reason: 'slice' | 'fracture' | 'detach' | 'reshape') => void>();
  public readonly lineage = new LineageRegistry();

  public lastCastFragments = 0;
  public totalSlicesCount = 0;
  public lastGeometryExecMs = 0;

  private scene: THREE.Scene;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
  }

  public async init(): Promise<void> {
    await RAPIER.init();
    this.world = new RAPIER.World(CONFIG.physics.gravity);
    this.eventQueue = new RAPIER.EventQueue(true);
  }

  public setTimeScale(scale: number): void {
    this.timeScale = Math.max(0, Math.min(1, scale));
  }

  public getTimeScale(): number {
    return this.timeScale;
  }

  public resetAccumulator(): void {
    this.accumulator = 0;
    this.realAccumulator = 0;
  }

  public setDefaultTimestep(): void {
    if (this.world) {
      this.world.timestep = CONFIG.physics.fixedDt;
    }
  }

  public markAuthored(entity: SliceableEntity, group: string, materialId: number): void {
    const { x, y, z } = entity.currPos;
    entity.placementId = `${group}.${x.toFixed(2)},${y.toFixed(2)},${z.toFixed(2)}`;
    entity.regionId = regionAt(x, z);
    const surface = materialId === MaterialId.PLASTER ? 'plaster' :
      materialId === MaterialId.ROOF_TILE || materialId === MaterialId.ROOF_SLATE || materialId === MaterialId.ROOF_MOSS ? 'tile' :
        entity.kind === 'concrete' ? 'stone' : entity.kind;
    entity.environmentMaterial = this.materialTags(surface);
    const rec = this.lineage.get(entity.id);
    if (rec) {
      rec.placementId = entity.placementId;
      rec.surface = surface;
      rec.origin = 'authored';
    }
  }

  public materialTags(surface: EnvironmentMaterialTags['surface']): EnvironmentMaterialTags {
    return {
      surface,
      flammability: surface === 'wood' ? .85 : surface === 'tile' ? .12 : 0,
      conductivity: surface === 'metal' ? 1 : surface === 'ice' ? .25 : surface === 'stone' ? .18 : surface === 'wood' ? .12 : .10,
      wetnessResponse: surface === 'metal' ? .25 : surface === 'ice' ? .9 : .68,
      earthSource: surface === 'stone',
    };
  }

  private inheritPlacement(source: SliceableEntity, fragment: SliceableEntity): void {
    fragment.placementId = source.placementId;
    fragment.regionId = source.regionId;
    fragment.environmentMaterial = source.environmentMaterial;
  }

  public getEntityRef(entity: SliceableEntity): EntityRef {
    return { id: entity.id, generation: entity.generation, epoch: this.worldGeneration, timeline: this.timeline };
  }

  public resolveEntityRef(ref: EntityRef | null | undefined): SliceableEntity | undefined {
    if (!ref || ref.epoch !== this.worldGeneration || (ref.timeline ?? 0) !== this.timeline) return undefined;
    const ent = this.entities.get(ref.id);
    return ent && ent.generation === ref.generation ? ent : undefined;
  }

  public getSupportNode(nodeId: string | undefined): SupportNode | undefined {
    return nodeId ? this.supportNodes.get(nodeId) : undefined;
  }

  public snapshotSupport(): Map<string, Pick<SupportNode, 'intact' | 'impactCapacity'>> {
    return new Map(Array.from(this.supportNodes, ([id, node]) =>
      [id, { intact: node.intact, impactCapacity: node.impactCapacity }]));
  }

  public restoreSupport(snapshot: ReturnType<PhysicsRegistry['snapshotSupport']>): void {
    for (const [id, node] of this.supportNodes) {
      const state = snapshot.get(id);
      node.intact = state?.intact ?? false;
      node.impactCapacity = state?.impactCapacity;
    }
  }

  public captureSimulationTick(): number {
    return this.simulationTick;
  }

  public restoreSimulationTick(tick: number): void {
    this.simulationTick = tick;
    this.timeline++;
    this.eventQueue.clear();
    this.impactCues.length = 0;
    this.preImpactMotions.clear();
    this.actorImpactTicks.clear();
    this.resetAccumulator();
    this.refreshSceneQueries();
  }

  public describeColliders(entity: SliceableEntity): RAPIER.ColliderDesc[] {
    const p = entity.body.translation();
    const inverse = new THREE.Quaternion().copy(entity.body.rotation()).invert();
    return entity.colliders.map((col) => {
      const offset = new THREE.Vector3().copy(col.translation()).sub(p).applyQuaternion(inverse);
      const rotation = new THREE.Quaternion().copy(col.rotation()).premultiply(inverse);
      return new RAPIER.ColliderDesc(col.shape)
        .setTranslation(offset.x, offset.y, offset.z)
        .setRotation(rotation)
        .setEnabled(col.isEnabled())
        .setSensor(col.isSensor())
        .setMass(col.mass())
        .setFriction(col.friction())
        .setRestitution(col.restitution())
        .setFrictionCombineRule(col.frictionCombineRule())
        .setRestitutionCombineRule(col.restitutionCombineRule())
        .setCollisionGroups(col.collisionGroups())
        .setSolverGroups(col.solverGroups())
        .setContactSkin(col.contactSkin())
        .setActiveCollisionTypes(col.activeCollisionTypes())
        .setActiveHooks(this.transientContactFilters.get(col)?.hooks ?? col.activeHooks())
        .setActiveEvents(col.activeEvents());
    });
  }

  public prepareGeometryRestore(entity: SliceableEntity, assembly: VisualAssembly, descs: RAPIER.ColliderDesc[]) {
    if (!descs.length) throw new Error('Historical collision geometry is unavailable');
    const mesh = buildGroupFromAssembly(assembly);
    const colliders: RAPIER.Collider[] = [];
    const discard = (): void => {
      for (const collider of colliders) this.world.removeCollider(collider, false);
      disposeGroupGeometries(mesh);
      entity.body.recomputeMassPropertiesFromColliders();
    };
    try {
      for (const desc of descs) colliders.push(this.world.createCollider(desc, entity.body));
    } catch (error) {
      discard();
      throw error;
    }
    return {
      discard,
      commit: () => {
        entity.releaseRenderInstance?.();
        this.scene.remove(entity.mesh);
        disposeGroupGeometries(entity.mesh);
        for (const collider of entity.colliders) {
          this.colliderHandleToEntity.delete(collider.handle);
          this.phaseParticipants.delete(collider.handle);
          this.world.removeCollider(collider, false);
        }
        for (const collider of colliders) this.colliderHandleToEntity.set(collider.handle, entity);
        entity.colliders = colliders;
        entity.assembly = assembly;
        entity.mesh = mesh;
        this.scene.add(mesh);
        this.topologyVersion++;
        entity.body.recomputeMassPropertiesFromColliders();
        this.syncEntityInterpolation(entity);
      },
    };
  }

  public alignWorldInterpolation(): void {
    for (const entity of this.entities.values()) {
      if (entity.isFixed || entity.id === this.heldEntityId) continue;
      entity.currPos.copy(entity.body.translation());
      entity.currQuat.copy(entity.body.rotation());
      this.syncEntityInterpolation(entity);
    }
  }

  public tagSolidVolume(collider: RAPIER.Collider, contains: (point: RAPIER.Vector) => boolean): void {
    this.solidVolumes.push({ collider, contains });
  }

  public solidVolumeAt(point: RAPIER.Vector): RAPIER.Collider | undefined {
    return this.solidVolumes.find((volume) => volume.contains(point))?.collider;
  }

  public refreshSceneQueries(): void {
    if (this.world) {
      this.world.propagateModifiedBodyPositionsToColliders();
      this.world.updateSceneQueries();
    }
  }

  public tagTerrain(collider: RAPIER.Collider): void {
    this.terrainColliders.add(collider);
  }

  public isTerrain(collider: RAPIER.Collider): boolean {
    return this.terrainColliders.has(collider);
  }

  public protectCollider(collider: RAPIER.Collider, reason: string): RAPIER.Collider {
    this.protectedColliders.set(collider, reason);
    return collider;
  }

  public interactionBlocker(collider: RAPIER.Collider): string | undefined {
    const protection = this.protectedColliders.get(collider);
    if (protection) return protection;
    const entity = this.getEntityByCollider(collider);
    if (!entity) return this.isTerrain(collider) ? 'Terrain uses ground editing' : 'Unregistered collider';
    if (entity.temporallyFrozen) return 'Frozen in time';
    if (entity.id === this.heldEntityId) return 'Held by the player';
    if (!entity.isFixed && !entity.body.isDynamic()) return 'Body is controlled by another system';
    return undefined;
  }

  public describeInteraction(collider: RAPIER.Collider): string {
    const entity = this.getEntityByCollider(collider);
    if (!entity) return this.interactionBlocker(collider) ?? 'Solid world geometry';
    const support = this.getSupportNode(entity.supportNodeId);
    const parts = [`${entity.label ?? entity.kind} #${entity.id}`, `${entity.colliders.length} hulls`,
      entity.isFixed ? 'fixed' : entity.body.isDynamic() ? 'dynamic' : 'kinematic'];
    if (support?.intact) parts.push(support.anchored ? 'ground anchor' : 'attached support');
    const blocker = this.interactionBlocker(collider);
    parts.push(blocker ?? (entity.isFixed ? 'destructible, detach first to move' : 'destructible, movable'));
    if (this.lineage.get(entity.id)?.origin === 'ice') parts.push('water-bound ice');
    return parts.join(' · ');
  }

  public tagPhaseSurface(collider: RAPIER.Collider, support: boolean, visual?: THREE.Object3D): void {
    if (support) this.phaseSupports.add(collider);
    if (visual) this.phaseVisuals.set(collider, visual);
  }

  public getPhaseVisual(collider: RAPIER.Collider): THREE.Object3D | undefined {
    return this.getEntityByCollider(collider)?.mesh ?? this.phaseVisuals.get(collider);
  }

  public isPhaseSupport(collider: RAPIER.Collider): boolean {
    if (this.isTerrain(collider) || this.phaseSupports.has(collider)) return true;
    const entity = this.getEntityByCollider(collider);
    if (!entity?.isFixed || !entity.body.isFixed() || entity.isFragment) return false;
    const node = entity.supportNodeId;
    if (node !== undefined && !this.isSupportNodeIntact(node)) return false;
    return this.phaseDecks.has(entity) || (node !== undefined && /_roof|porchRoof/.test(node));
  }

  public tagPhaseDeck(entity: SliceableEntity | null): void {
    if (!entity) return;
    this.phaseDecks.add(entity);
    const record = this.lineage.get(entity.id);
    if (record) record.phaseDeck = true;
  }

  public restoreEntityTags(entity: SliceableEntity): void {
    if (this.lineage.get(entity.id)?.phaseDeck) this.tagPhaseDeck(entity);
  }

  public setPhaseParticipant(collider: RAPIER.Collider, phased: boolean): void {
    if (phased) this.phaseParticipants.add(collider.handle);
    else this.phaseParticipants.delete(collider.handle);
  }

  public setHeldEntityId(entityId: number | null): void {
    this.heldEntityId = entityId;
  }

  public getHeldEntityId(): number | null {
    return this.heldEntityId;
  }

  public setPhysicsHooks(hooks: RAPIER.PhysicsHooks | undefined): void {
    this.physicsHooks = hooks;
  }

  public retainContactFilter(collider: RAPIER.Collider): void {
    const current = this.transientContactFilters.get(collider);
    if (current) {
      current.users++;
      return;
    }
    const hooks = collider.activeHooks();
    this.transientContactFilters.set(collider, { hooks, users: 1 });
    collider.setActiveHooks(hooks | RAPIER.ActiveHooks.FILTER_CONTACT_PAIRS);
  }

  public releaseContactFilter(collider: RAPIER.Collider): void {
    const current = this.transientContactFilters.get(collider);
    if (!current || --current.users > 0) return;
    this.transientContactFilters.delete(collider);
    if (collider.isValid()) collider.setActiveHooks(current.hooks);
  }

  public setPortalStepHooks(
    before?: (dt: number) => void,
    after?: (dt: number) => void
  ): void {
    this.stepPortalBefore = before;
    this.stepPortalAfter = after;
  }

  public markPortalCrossed(entity: SliceableEntity): void {
    entity.impactBornTick = this.simulationTick;
    entity.sleepSynced = false;
    entity.prevPos.copy(entity.currPos);
    entity.prevQuat.copy(entity.currQuat);
  }

  public getSimulationTick(): number {
    return this.simulationTick;
  }

  public isSupportNodeIntact(nodeId: string | undefined): boolean {
    if (!nodeId) return false;
    return this.supportNodes.get(nodeId)?.intact === true;
  }

  public hasAnyJoints(): boolean {
    return (this.world?.impulseJoints.len() ?? 0) > 0 || (this.world?.multibodyJoints.len() ?? 0) > 0;
  }

  public addEntityRemovedListener(listener: (entityId: number, reason: LineageEndReason) => void): () => void {
    this.entityRemovedListeners.add(listener);
    return () => this.entityRemovedListeners.delete(listener);
  }

  public addEntitySplitListener(
    listener: (parent: SliceableEntity, children: SliceableEntity[], reason: 'slice' | 'fracture' | 'detach' | 'reshape') => void
  ): () => void {
    this.entitySplitListeners.add(listener);
    return () => this.entitySplitListeners.delete(listener);
  }

  public setOnEntityRemoved(listener: ((entityId: number) => void) | null): void {
    if (listener) this.entityRemovedListeners.add(listener);
  }

  public getEntityByCollider(collider: RAPIER.Collider | null | undefined): SliceableEntity | undefined {
    if (!collider) return undefined;
    return this.colliderHandleToEntity.get(collider.handle);
  }

  public isEntityValid(entityId: number, generation: number): boolean {
    const ent = this.entities.get(entityId);
    return !!ent && ent.generation === generation;
  }

  public syncEntityInterpolation(entity: SliceableEntity): void {
    entity.prevPos.copy(entity.currPos);
    entity.prevQuat.copy(entity.currQuat);
    entity.mesh.position.copy(entity.currPos);
    entity.mesh.quaternion.copy(entity.currQuat);
  }

  public getRealInterpolationAlpha(): number {
    return Math.min(1, this.realAccumulator / CONFIG.physics.fixedDt);
  }

  public getActiveFragmentCount(): number {
    return this.fragmentCount;
  }

  public getDynamicBodyCount(): number {
    return this.movable.size;
  }

  public hasBodyJoints(body: RAPIER.RigidBody): boolean {
    let attached = false;
    const markAttached = () => { attached = true; };
    this.world.impulseJoints.forEachJointHandleAttachedToRigidBody(body.handle, markAttached);
    this.world.multibodyJoints.forEachJointHandleAttachedToRigidBody(body.handle, markAttached);
    return attached;
  }

  public getTotalBodyCount(): number {
    return this.entities.size;
  }

  public addStaticBox(
    cx: number,
    cy: number,
    cz: number,
    hx: number,
    hy: number,
    hz: number,
    friction = 0.85,
    restitution = 0.04,
    yaw = 0,
    pitch = 0
  ): RAPIER.Collider {
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ'));
    const desc = RAPIER.ColliderDesc.cuboid(hx, hy, hz)
      .setTranslation(cx, cy, cz)
      .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
      .setFriction(friction)
      .setRestitution(restitution);
    const col = this.world.createCollider(desc);
    return col;
  }

  public addStaticCylinder(
    cx: number,
    cy: number,
    cz: number,
    halfHeight: number,
    radius: number,
    friction = 0.8
  ): RAPIER.Collider {
    const desc = RAPIER.ColliderDesc.cylinder(halfHeight, radius)
      .setTranslation(cx, cy, cz)
      .setFriction(friction);
    const col = this.world.createCollider(desc);
    return col;
  }

  public registerSupportNode(
    id: string,
    anchored: boolean,
    supportSets: string[][] = []
  ): void {
    this.supportNodes.set(id, {
      id,
      anchored,
      supportSets,
      entityIds: new Set<number>(),
      intact: true,
    });
  }

  public removeEmptySupportNode(id: string): void {
    if (this.supportNodes.get(id)?.entityIds.size === 0) this.supportNodes.delete(id);
  }

  public spawnSliceable(
    poly: ConvexPolyhedron,
    kind: PropMaterialKind,
    pos: THREE.Vector3,
    quat: THREE.Quaternion,
    linvel?: THREE.Vector3,
    angvel?: THREE.Vector3,
    isFragment = false,
    isFixed = false,
    supportNodeId?: string,
    label?: string
  ): SliceableEntity | null {
    const assembly = assemblyFromConvexPoly(poly);
    return this.spawnVisualSliceable(
      assembly,
      kind,
      pos,
      quat,
      linvel,
      angvel,
      isFragment,
      isFixed,
      supportNodeId,
      undefined,
      label
    );
  }

  public spawnVisualSliceable(
    assembly: VisualAssembly,
    kind: PropMaterialKind,
    pos: THREE.Vector3,
    quat: THREE.Quaternion,
    linvel?: THREE.Vector3,
    angvel?: THREE.Vector3,
    isFragment = false,
    isFixed = false,
    supportNodeId?: string,
    precomputedDescs?: RAPIER.ColliderDesc[],
    label?: string,
    identity?: { id: number; generation: number }
  ): SliceableEntity | null {
    if (identity && this.entities.has(identity.id)) return null;
    const colliderDescs =
      precomputedDescs ?? createColliderDescsForAssembly(assembly, kind, true, isFragment ? 64 : 220);
    if (colliderDescs.length === 0) return null;

    const speed = linvel ? linvel.length() : 0;
    const ccdSpeed = Math.max(15, assembly.boundingRadius * 28);
    const useCcd =
      !isFixed &&
      isFragment &&
      speed > ccdSpeed &&
      assembly.boundingRadius < 1.35;

    const bodyDesc = isFixed
      ? RAPIER.RigidBodyDesc.fixed()
          .setTranslation(pos.x, pos.y, pos.z)
          .setRotation({ x: quat.x, y: quat.y, z: quat.z, w: quat.w })
      : RAPIER.RigidBodyDesc.dynamic()
          .setTranslation(pos.x, pos.y, pos.z)
          .setRotation({ x: quat.x, y: quat.y, z: quat.z, w: quat.w })
          .setLinearDamping(0.08)
          .setAngularDamping(0.12)
          .setCcdEnabled(useCcd);

    if (!isFixed && linvel) {
      bodyDesc.setLinvel(linvel.x, linvel.y, linvel.z);
    }
    if (!isFixed && angvel) {
      bodyDesc.setAngvel({ x: angvel.x, y: angvel.y, z: angvel.z });
    }

    const body = this.world.createRigidBody(bodyDesc);
    const colliders: RAPIER.Collider[] = [];
    let group: THREE.Group;
    try {
      for (const desc of colliderDescs) colliders.push(this.world.createCollider(desc, body));
      group = buildGroupFromAssembly(assembly);
    } catch (error) {
      this.world.removeRigidBody(body);
      throw error;
    }
    group.position.copy(pos);
    group.quaternion.copy(quat);
    this.scene.add(group);

    const entity: SliceableEntity = {
      id: identity?.id ?? this.nextId++,
      generation: identity?.generation ?? 0,
      assembly,
      kind,
      label,
      mesh: group,
      body,
      colliders,
      isFragment,
      isFixed,
      supportNodeId,
      baseMinY: computeAssemblyWorldMinY(assembly, pos, quat),
      prevPos: pos.clone(),
      prevQuat: quat.clone(),
      currPos: pos.clone(),
      currQuat: quat.clone(),
      environmentMaterial: this.materialTags(kind === 'concrete' ? 'stone' : kind),
      impactGeneration: 0,
      impactBornTick: -Infinity,
    };

    if (supportNodeId) {
      const node = this.supportNodes.get(supportNodeId);
      if (node) node.entityIds.add(entity.id);
    }

    this.entities.set(entity.id, entity);
    if (!entity.isFixed) this.movable.add(entity);
    if (entity.isFragment) this.fragmentCount++;
    this.topologyVersion++;
    for (const col of colliders) {
      this.colliderHandleToEntity.set(col.handle, entity);
    }
    this.lineage.registerSpawn({
      id: entity.id,
      generation: entity.generation,
      kind,
      label,
      surface: entity.environmentMaterial?.surface ?? (kind === 'concrete' ? 'stone' : kind),
      origin: isFragment ? 'fragment' : 'spawned',
      pos,
      quat,
      volume: assembly.volume,
      assembly: isFragment ? undefined : assembly,
      isFixed,
      isFragment,
      baseMinY: entity.baseMinY,
      environmentMaterial: entity.environmentMaterial,
      placementId: entity.placementId,
      supportNodeId,
      supportNodeMeta: this.getSupportNode(supportNodeId),
    });
    return entity;
  }

  public markEntityOrigin(entity: SliceableEntity, origin: LineageOrigin, surface?: EnvironmentMaterialTags['surface'], iceVolume?: number): void {
    if (surface) {
      entity.environmentMaterial = this.materialTags(surface);
    }
    this.lineage.setOrigin(entity.id, origin, iceVolume);
  }

  public attachDecorToEntity(entity: SliceableEntity | null, decor: THREE.Object3D): void {
    if (!entity) return;
    entity.releaseRenderInstance?.();
    mergeObjectIntoAssembly(entity.assembly, decor, entity.kind);
    this.scene.remove(entity.mesh);
    disposeGroupGeometries(entity.mesh);
    entity.mesh = buildGroupFromAssembly(entity.assembly);
    entity.mesh.position.copy(entity.currPos);
    entity.mesh.quaternion.copy(entity.currQuat);
    this.scene.add(entity.mesh);
  }

  public removeSliceable(entity: SliceableEntity, reason: LineageEndReason = 'removed'): void {
    if (this.entities.get(entity.id) !== entity) return;
    entity.releaseRenderInstance?.();
    const record = this.lineage.get(entity.id);
    if (record?.rootId === entity.id) {
      this.lineage.updateIntactPose(entity.id, new THREE.Vector3().copy(entity.body.translation()),
        new THREE.Quaternion().copy(entity.body.rotation()), entity.scaleState);
      record.environmentMaterial = entity.environmentMaterial;
      record.colliderDescs = this.describeColliders(entity);
      if (entity.scaleState) record.assembly = entity.assembly;
    }
    if (this.heldEntityId === entity.id) {
      this.heldEntityId = null;
    }
    for (const listener of this.entityRemovedListeners) {
      listener(entity.id, reason);
    }
    this.lineage.markRemoved(entity.id, reason);
    if (entity.supportNodeId) {
      const node = this.supportNodes.get(entity.supportNodeId);
      if (node) node.entityIds.delete(entity.id);
    }
    for (const col of entity.colliders) {
      this.colliderHandleToEntity.delete(col.handle);
    }
    this.entities.delete(entity.id);
    this.movable.delete(entity);
    if (entity.isFragment) this.fragmentCount--;
    this.topologyVersion++;
    this.scene.remove(entity.mesh);
    disposeGroupGeometries(entity.mesh);
    this.world.removeRigidBody(entity.body);
  }

  public detachEntityToDynamic(
    entity: SliceableEntity,
    wakeVel?: THREE.Vector3
  ): { piece: SliceableEntity | null; collapsePositions: THREE.Vector3[] } {
    if (this.entities.get(entity.id) !== entity) return { piece: null, collapsePositions: [] };
    if (!entity.isFixed) return { piece: entity, collapsePositions: [] };
    const node = this.getSupportNode(entity.supportNodeId);
    const losesSupport = !!node?.intact && !Array.from(node.entityIds).some((id) =>
      id !== entity.id && this.entities.get(id)?.isFixed);
    const unsupported = losesSupport ? this.unsupportedNodes(node.id) : [];
    const collapseBodies = unsupported.reduce((sum, part) =>
      sum + Array.from(part.entityIds).filter((id) => this.entities.get(id)?.isFixed).length, 0);
    if (this.getDynamicBodyCount() + 1 + collapseBodies > CONFIG.slicer.maxDynamicBodies) {
      return { piece: null, collapsePositions: [] };
    }
    const piece = this.convertFixedEntityToDynamic(entity, wakeVel);
    if (!piece || !losesSupport) return { piece, collapsePositions: [] };
    node.intact = false;
    return { piece, collapsePositions: this.evaluateSupportCollapse(unsupported) };
  }

  public canManipulateMatter(entity: SliceableEntity): boolean {
    return this.entities.get(entity.id) === entity && this.heldEntityId !== entity.id &&
      !entity.temporallyFrozen && (entity.isFixed || entity.body.isDynamic()) &&
      this.lineage.get(entity.id)?.origin !== 'ice';
  }

  private structuralResistance(entity: SliceableEntity): number {
    return (entity.structuralIntegrity ?? 1) * (entity.matterBraced ? 1.5 : 1);
  }

  public changeStructuralIntegrity(entity: SliceableEntity, change: number | 'normal'): boolean {
    if (!this.canManipulateMatter(entity)) return false;
    const integrity = change === 'normal' ? 1 :
      THREE.MathUtils.clamp((entity.structuralIntegrity ?? 1) + change, 0.22, 2.6);
    entity.structuralIntegrity = integrity === 1 ? undefined : integrity;
    if (integrity <= 0.28 && entity.isFixed && entity.supportNodeId) this.detachEntityToDynamic(entity);
    return true;
  }

  public disassembleMatter(entity: SliceableEntity, point: THREE.Vector3, direction: THREE.Vector3,
    radius: number, intensity: number): boolean {
    if (!this.canManipulateMatter(entity) || this.fracturesRemaining <= 0) return false;
    const strength = intensity / Math.sqrt(this.structuralResistance(entity));
    const size = entity.assembly.max.clone().sub(entity.assembly.min);
    const localDiameter = Math.max(size.x, size.y, size.z);
    const complete = strength >= 0.92 && localDiameter <= radius * (entity.isFixed ? 1.1 : 1.7);
    if (complete || (!entity.isFixed && entity.isFragment && entity.assembly.volume < 0.11 && strength > 0.42)) {
      return !!this.commitImpactFracture(entity, { pieces: [], through: true, severed: true }, null);
    }
    const width = Math.max(0.34, Math.min(radius * (0.4 + strength * 0.38), 3.4));
    const plan = buildImpactFracture({
      assembly: entity.assembly, position: entity.currPos, rotation: entity.currQuat,
      fixed: entity.isFixed, anchored: this.getSupportNode(entity.supportNodeId)?.anchored ?? true,
      trunkHit: !!entity.assembly.isTreeLike, direction,
      center: entity.isFixed ? point : entity.currPos,
      width, height: width * (0.72 + strength * 0.4),
      depth: entity.isFixed && strength < 0.66 ? Math.max(0.22, width * 0.48) : undefined,
    });
    if (plan) {
      if (strength >= 0.92 && entity.isFixed) plan.pieces = plan.pieces.filter((piece) => piece.fixed);
      return !!this.commitImpactFracture(entity, plan, null);
    }
    if (!entity.isFixed && strength > 0.67 && localDiameter < radius) {
      return !!this.commitImpactFracture(entity, { pieces: [], through: true, severed: true }, null);
    }
    this.recordImpactDamage(entity, point, this.findImpactDamage(entity, point), strength);
    return false;
  }

  public carveSpatialCorridor(entity: SliceableEntity, start: THREE.Vector3, end: THREE.Vector3,
    direction: THREE.Vector3, radius: number, mode: 'carve' | 'erase' | 'fragment', budget: { pieces: number; work: number },
    hitPoint: THREE.Vector3, resistanceScale = 1):
    { status: 'cut'; children: SliceableEntity[]; ejected: SliceableEntity[] } | { status: 'miss' | 'busy' | 'blocked' | 'budget' } {
    if (this.entities.get(entity.id) !== entity || this.heldEntityId === entity.id || entity.temporallyFrozen ||
      (!entity.isFixed && !entity.body.isDynamic()) ||
      entity.colliders.some((collider) => this.protectedColliders.has(collider))) return { status: 'blocked' };
    if (this.fracturesRemaining <= 0) return { status: 'busy' };
    const support = this.getSupportNode(entity.supportNodeId);
    const request = {
      assembly: entity.assembly,
      position: new THREE.Vector3().copy(entity.body.translation()),
      rotation: new THREE.Quaternion().copy(entity.body.rotation()),
      fixed: entity.isFixed, anchored: support?.anchored ?? true, trunkHit: false,
      direction, center: start, width: radius, height: radius,
    };
    const result = buildSpatialCarve(request, start, end, radius, mode);
    if (result === 'miss') return { status: 'miss' };
    const resistance = CONFIG.impact.resistance[entity.assembly.impactMaterial ?? entity.kind];
    const workPerVolume = (0.4 + Math.sqrt(resistance) * 0.13) *
      Math.sqrt(this.structuralResistance(entity)) * resistanceScale;
    let plan = result === 'unsupported' ? null : result.plan;
    let work = 0.8 + (result === 'unsupported' ? entity.assembly.volume : result.removedVolume) * workPerVolume;
    if (plan && mode !== 'fragment' &&
      (plan.pieces.length > budget.pieces || this.fragmentCount + plan.pieces.length > CONFIG.slicer.maxActiveFragments ||
        this.movable.size - Number(!entity.isFixed) + plan.pieces.filter((piece) => !piece.fixed).length > CONFIG.slicer.maxDynamicBodies)) {
      plan = { ...plan, pieces: plan.pieces.filter((piece) => !piece.ejected) };
    }
    if (plan && (budget.pieces < plan.pieces.length || budget.work < work)) return { status: 'budget' };
    const failure: { reason?: 'capacity' | 'hull' } = {};
    const commit = (candidate: ImpactFracture) => this.commitImpactFracture(entity, candidate, null, 0, 0, 1, 0, failure);
    let committed = plan ? commit(plan) : null;
    if (!committed) {
      // A malformed imported hull can still be breached through the impact pipeline.
      // Whole-component removal is reserved for pieces contained by the swept bore.
      const axis = end.clone().sub(start);
      const length = axis.dot(direction);
      const local = entity.assembly;
      const corner = new THREE.Vector3();
      let contained = true;
      for (const x of [local.min.x, local.max.x]) for (const y of [local.min.y, local.max.y]) {
        for (const z of [local.min.z, local.max.z]) {
          corner.set(x, y, z).applyQuaternion(request.rotation).add(request.position).sub(start);
          const axial = corner.dot(direction);
          if (axial < -radius || axial > length + radius ||
            corner.addScaledVector(direction, -axial).lengthSq() > radius * radius) contained = false;
        }
      }
      if (contained) {
        plan = { pieces: [], through: true, severed: true, leavesMissingMatter: true };
      } else if (!plan || failure.reason === 'hull') {
        plan = buildImpactFracture({ ...request, center: hitPoint, width: radius, height: radius,
          trunkHit: !!entity.assembly.isTreeLike });
      } else {
        return { status: 'busy' };
      }
      if (!plan) return { status: 'blocked' };
      work = 0.8 + (contained ? entity.assembly.volume : Math.min(entity.assembly.volume, radius ** 3 * 2)) * workPerVolume;
      if (budget.pieces < plan.pieces.length || budget.work < work) return { status: 'budget' };
      committed = commit(plan);
      if (!committed) return { status: failure.reason === 'capacity' ? 'busy' : 'blocked' };
    }
    budget.pieces -= plan!.pieces.length;
    budget.work -= work;
    if (this.impactCues.length < 10) this.impactCues.push({
      source: 'spatial-purple', outcome: 'fracture', kind: entity.kind, position: hitPoint.clone(),
      normal: direction.clone().negate(), direction: direction.clone(),
      strength: THREE.MathUtils.clamp(0.35 + work * 0.025, 0.35, 1),
      collapsePositions: committed.collapsePositions,
    });
    const ejected = committed.children.filter((_, i) => plan!.pieces[i].ejected);
    return { status: 'cut', children: committed.children, ejected };
  }

  public replaceMatterShape(entity: SliceableEntity, assembly: VisualAssembly, position: THREE.Vector3,
    rotation: THREE.Quaternion, colliders: RAPIER.ColliderDesc[]): SliceableEntity | null {
    if (!this.canManipulateMatter(entity) || entity.isFixed || entity.isFragment || !colliders.length ||
      this.lineage.get(entity.id)?.fusionMembers) return null;
    const piece = this.spawnVisualSliceable(assembly, entity.kind, position, rotation,
      new THREE.Vector3().copy(entity.body.linvel()), new THREE.Vector3().copy(entity.body.angvel()),
      false, false, undefined, colliders, entity.label);
    if (!piece) return null;
    this.inheritPlacement(entity, piece);
    piece.structuralIntegrity = entity.structuralIntegrity;
    this.removeSliceable(entity, 'reshape');
    this.lineage.linkSplit(entity.id, [{ id: piece.id, volume: piece.assembly.volume }], 'reshape');
    for (const listener of this.entitySplitListeners) listener(entity, [piece], 'reshape');
    this.refreshSceneQueries();
    return piece;
  }

  public applyEnvironmentalDamage(
    entity: SliceableEntity,
    point: THREE.Vector3,
    amount: number,
    options?: { allowDetach?: boolean; wakeVel?: THREE.Vector3; impactGeneration?: number }
  ): { damaged: boolean; detached: boolean; piece?: SliceableEntity | null; collapsePositions: THREE.Vector3[] } {
    if (this.entities.get(entity.id) !== entity || entity.temporallyFrozen || amount <= 0) {
      return { damaged: false, detached: false, collapsePositions: [] };
    }
    const patch = this.findImpactDamage(entity, point);
    const ratio = THREE.MathUtils.clamp(amount / this.structuralResistance(entity), 0.01, 1.0);
    const total = (patch?.amount ?? 0) + ratio * 0.45;
    if (patch) {
      patch.amount = Math.min(1.0, total);
    } else {
      entity.impactDamage ??= [];
      if (entity.impactDamage.length >= 3) entity.impactDamage.shift();
      entity.impactDamage.push({ center: this.impactLocalPoint(entity, point), amount: Math.min(1.0, ratio * 0.45) });
    }

    if (options?.allowDetach && entity.isFixed && total >= 0.85) {
      const support = entity.supportNodeId ? this.supportNodes.get(entity.supportNodeId) : undefined;
      if (!support || !support.anchored || total >= 0.96) {
        const res = this.detachEntityToDynamic(entity, options.wakeVel);
        if (res.piece && options.impactGeneration !== undefined) {
          res.piece.impactGeneration = options.impactGeneration;
          res.piece.impactBornTick = this.simulationTick;
        }
        return { damaged: true, detached: !!res.piece, piece: res.piece, collapsePositions: res.collapsePositions };
      }
    }
    return { damaged: true, detached: false, collapsePositions: [] };
  }

  private convertFixedEntityToDynamic(
    entity: SliceableEntity,
    wakeVel?: THREE.Vector3
  ): SliceableEntity | null {
    if (!entity.isFixed) return entity;
    const assembly = entity.assembly;
    const kind = entity.kind;
    const pos = entity.currPos.clone();
    const quat = entity.currQuat.clone();

    const label = entity.label;
    const prevRec = this.lineage.get(entity.id);
    const piece = this.spawnVisualSliceable(
      assembly,
      kind,
      pos,
      quat,
      wakeVel ?? new THREE.Vector3(0, -0.25, 0),
      new THREE.Vector3((Math.random() - 0.5) * 0.28, 0, (Math.random() - 0.5) * 0.28),
      entity.isFragment,
      false,
      undefined,
      this.describeColliders(entity),
      label
    );
    if (piece) {
      this.removeSliceable(entity, 'detach');
      this.inheritPlacement(entity, piece);
      piece.impactGeneration = entity.impactGeneration;
      this.lineage.linkSplit(entity.id, [{ id: piece.id, volume: piece.assembly.volume }], 'detach');
      if (prevRec?.origin === 'ice') {
        this.lineage.setOrigin(piece.id, 'ice', prevRec.iceVolume);
      }
      for (const listener of this.entitySplitListeners) {
        listener(entity, [piece], 'detach');
      }
    }
    return piece;
  }

  private unsupportedNodes(failed?: string): SupportNode[] {
    let changed = true;
    const newlyCollapsed: SupportNode[] = [];
    const failedIds = new Set<string>();
    if (failed) failedIds.add(failed);

    while (changed) {
      changed = false;
      for (const node of this.supportNodes.values()) {
        if (!node.intact || node.anchored || failedIds.has(node.id)) continue;
        const stillSupported = node.supportSets.some((reqSet) =>
          reqSet.every((depId) => {
            const dep = this.supportNodes.get(depId);
            return dep?.intact && !failedIds.has(depId);
          })
        );
        if (!stillSupported) {
          failedIds.add(node.id);
          newlyCollapsed.push(node);
          changed = true;
        }
      }
    }
    return newlyCollapsed;
  }

  private evaluateSupportCollapse(nodes = this.unsupportedNodes(), impactGeneration?: number): THREE.Vector3[] {
    const collapsePositions: THREE.Vector3[] = [];
    for (const node of nodes) {
      node.intact = false;
      for (const eid of Array.from(node.entityIds)) {
        const ent = this.entities.get(eid);
        if (ent && ent.isFixed) {
          collapsePositions.push(ent.currPos.clone());
          const piece = this.convertFixedEntityToDynamic(ent, new THREE.Vector3(0, -0.4, 0));
          if (piece && impactGeneration !== undefined) {
            piece.impactGeneration = impactGeneration;
            piece.impactBornTick = this.simulationTick;
          }
        }
      }
    }
    if (collapsePositions.length) this.actors?.react(collapsePositions[0], 17);
    return collapsePositions;
  }

  public clearAllSliceables(): void {
    for (const entity of Array.from(this.entities.values())) {
      this.removeSliceable(entity);
    }
    this.entities.clear();
    this.movable.clear();
    this.fragmentCount = 0;
    this.colliderHandleToEntity.clear();
    this.supportNodes.clear();
    this.activeSlashes = [];
    this.fracturesRemaining = CONFIG.impact.fracturesPerFrame;
    this.impactCues.length = 0;
    this.simulationTick = 0;
    this.actorImpactTicks.clear();
    this.lastCastFragments = 0;
    this.totalSlicesCount = 0;
    this.lastGeometryExecMs = 0;
    this.accumulator = 0;
    this.realAccumulator = 0;
    this.timeScale = 1.0;
    this.heldEntityId = null;
    this.worldGeneration++;
    this.timeline = 0;
    this.lineage.reset(this.worldGeneration);
    this.setDefaultTimestep();
  }

  public clearTravelingSlashes(): void {
    this.activeSlashes.length = 0;
  }

  public get hasTravelingSlashes(): boolean { return this.activeSlashes.length > 0; }

  public queueTravelingSlash(spec: TravelingSlashSpec): void {
    this.activeSlashes.push({
      ...spec,
      delayRemainingMs: spec.delayMs,
      currDist: 0,
      hitEntityIds: new Set<number>(),
      hitActorKeys: new Set<ActorKey>(),
      hitsSoFar: 0,
      started: false,
    });
  }

  private getSlashIntersection(entity: SliceableEntity, aim: SlashAim) {
    return checkAssemblySegmentIntersection(
      entity.assembly, entity.currPos, entity.currQuat, aim.worldNormal, aim.worldOffset,
      aim.camPos, aim.camForward, aim.viewProjMatrix,
      aim.screenAx, aim.screenAy, aim.screenBx, aim.screenBy, aim.viewportW, aim.viewportH,
      aim.maxRange + aim.castOrigin.distanceTo(aim.camPos), aim.tolerancePx
    );
  }

  public previewSlash(aim: SlashAim): 'clear' | 'partial' | 'intersect' {
    const rotation = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), aim.worldNormal);
    const plane = new RAPIER.Cuboid(aim.maxRange, aim.maxRange, 0.16);
    const candidates = new Set<SliceableEntity>();
    this.world.intersectionsWithShape(aim.castOrigin, rotation, plane, (collider) => {
      const entity = this.colliderHandleToEntity.get(collider.handle);
      if (entity) candidates.add(entity);
      return true;
    }, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS);
    let partial = false;
    for (const entity of candidates) {
      if (entity.currPos.distanceTo(aim.castOrigin) - entity.assembly.boundingRadius > aim.maxRange) continue;
      const hit = this.getSlashIntersection(entity, aim);
      if (hit.fullyWithinSegment && hit.worldPoints.length >= 2
        && hit.worldPoints.some((point) => point.distanceTo(aim.castOrigin) <= aim.maxRange)) return 'intersect';
      partial ||= hit.partialHit && hit.worldPoints.length > 0;
    }
    return partial ? 'partial' : 'clear';
  }

  public advanceTravelingSlashes(realDt: number): TravelingUpdateResult {
    const hits: LiveHitEvent[] = [];
    const partialHits: PartialHitEvent[] = [];
    const collapsePositions: THREE.Vector3[] = [];
    let budgetExceeded = false;
    let partialOnly = false;

    if (this.activeSlashes.length === 0) {
      return { hits, partialHits, collapsePositions, budgetExceeded, partialOnly };
    }

    const startMs = performance.now();
    const dtMs = realDt * 1000;
    let frameSlices = 0;

    this.activeSlashes.sort((a, b) => a.slashIndex - b.slashIndex);

    for (let sIdx = 0; sIdx < this.activeSlashes.length; sIdx++) {
      const slash = this.activeSlashes[sIdx];
      let stepDt = realDt;
      if (!slash.started) {
        const delayMs = slash.delayRemainingMs;
        slash.delayRemainingMs = Math.max(0, delayMs - dtMs);
        if (slash.delayRemainingMs > 0) continue;
        slash.started = true;
        stepDt = Math.max(0, realDt - delayMs / 1000);
        slash.onLaunch?.();
      }

      const prevDist = slash.currDist;
      const nextDist = Math.min(slash.maxRange, prevDist + slash.travelSpeed * stepDt);
      slash.currDist = nextDist;
      slash.onAdvance?.(nextDist, Math.max(0, stepDt - (nextDist - prevDist) / slash.travelSpeed));

      if (this.actors) {
        const ax = slash.screenAx, ay = slash.screenAy;
        const sx = slash.screenBx - ax, sy = slash.screenBy - ay;
        const segmentSq = Math.max(1, sx * sx + sy * sy);
        for (const actor of this.actors.inRadius(slash.castOrigin, nextDist + 1,
          !!slash.source?.attacker && slash.source.faction !== 'player')) {
          const radius = actor.scale * .35;
          const relative = actor.pos.clone().sub(slash.castOrigin);
          if (actor.frozen || actor.key === slash.source?.attacker || slash.hitActorKeys.has(actor.key) || relative.length() < prevDist - actor.scale ||
            relative.dot(slash.camForward) < 0) continue;
          const distance = slash.worldNormal.dot(actor.pos) - slash.worldOffset;
          const reach = radius + Math.abs(slash.worldNormal.y) * actor.scale * .56;
          if (Math.abs(distance) > reach) continue;
          const projected = actor.pos.clone().addScaledVector(slash.worldNormal, -distance)
            .applyMatrix4(slash.viewProjMatrix);
          const dx = (projected.x + 1) * slash.viewportW / 2 - ax;
          const dy = (1 - projected.y) * slash.viewportH / 2 - ay;
          const t = THREE.MathUtils.clamp((dx * sx + dy * sy) / segmentSq, 0, 1);
          const screenRadius = radius * slash.viewportH / Math.max(2, relative.length());
          if (Math.hypot(dx - t * sx, dy - t * sy) > slash.tolerancePx + screenRadius) continue;
          slash.hitActorKeys.add(actor.key);
          const output = slash.output ?? 1;
          this.actors.hit(actor, relative.normalize().multiplyScalar(7 * output).add(new THREE.Vector3(0, 1.4, 0)),
            (slash.damage ?? 54) * output, slash.castOrigin, slash.source);
        }
      }

      interface SweptCandidate {
        ent: SliceableEntity;
        hitDist: number;
      }
      const candidates: SweptCandidate[] = [];

      for (const ent of this.entities.values()) {
        if (slash.hitEntityIds.has(ent.id)) continue;

        const originDist = ent.currPos.distanceTo(slash.castOrigin);
        if (originDist - ent.assembly.boundingRadius > nextDist) continue;
        if (originDist + ent.assembly.boundingRadius < prevDist - 0.35) continue;

        const toEnt = new THREE.Vector3().subVectors(ent.currPos, slash.castOrigin);
        if (toEnt.dot(slash.camForward) < -ent.assembly.boundingRadius * 0.75) continue;

        const check = this.getSlashIntersection(ent, slash);

        if (check.fullyWithinSegment && check.worldPoints.length >= 2) {
          let minHitDist = Infinity;
          for (const wp of check.worldPoints) {
            const d = wp.distanceTo(slash.castOrigin);
            if (d < minHitDist) minHitDist = d;
          }
          if (minHitDist <= nextDist && minHitDist >= -0.25) {
            candidates.push({ ent, hitDist: Math.max(0, minHitDist) });
          }
        } else if (check.partialHit && check.worldPoints.length > 0 && originDist <= nextDist) {
          slash.hitEntityIds.add(ent.id);
          partialHits.push({ points: check.worldPoints });
          partialOnly = true;
        }
      }

      candidates.sort((a, b) => a.hitDist - b.hitDist);

      for (const cand of candidates) {
        if (slash.hitsSoFar >= CONFIG.slicer.maxHitsPerSlash) break;

        const ent = cand.ent;
        if (!this.entities.has(ent.id)) continue;

        const fragDelta = ent.isFragment ? 1 : 2;
        if (
          this.getDynamicBodyCount() + 1 > CONFIG.slicer.maxDynamicBodies ||
          this.getActiveFragmentCount() + fragDelta > CONFIG.slicer.maxActiveFragments ||
          slash.castCounter.newPieces + 2 > CONFIG.slicer.maxNewPiecesPerCast
        ) {
          if (!slash.castCounter.budgetExceeded) {
            slash.castCounter.budgetExceeded = true;
            budgetExceeded = true;
          }
          slash.hitEntityIds.add(ent.id);
          continue;
        }

        // Slice & validate fragments + colliders BEFORE destroying original entity
        const result = sliceVisualAssembly(
          ent.assembly,
          ent.currPos,
          ent.currQuat,
          slash.worldNormal,
          slash.worldOffset
        );
        if (!result) {
          slash.hitEntityIds.add(ent.id);
          continue;
        }

        const posDescs = createColliderDescsForAssembly(result.positive, ent.kind);
        const negDescs = createColliderDescsForAssembly(result.negative, ent.kind);
        if (posDescs.length === 0 || negDescs.length === 0) {
          slash.hitEntityIds.add(ent.id);
          continue;
        }

        const lv = ent.isFixed ? { x: 0, y: 0, z: 0 } : ent.body.linvel();
        const av = ent.isFixed ? { x: 0, y: 0, z: 0 } : ent.body.angvel();
        const parentLinvel = new THREE.Vector3(lv.x, lv.y, lv.z);
        const parentAngvel = new THREE.Vector3(av.x, av.y, av.z);

        const posOffsetWorld = result.positiveCentroidOffset
          .clone()
          .applyQuaternion(ent.currQuat);
        const negOffsetWorld = result.negativeCentroidOffset
          .clone()
          .applyQuaternion(ent.currQuat);

        const sepOffset = CONFIG.physics.separationOffset;
        const sepSpeed = CONFIG.physics.separationImpulseSpeed;

        const posWorld = ent.currPos
          .clone()
          .add(posOffsetWorld)
          .addScaledVector(slash.worldNormal, sepOffset);
        const negWorld = ent.currPos
          .clone()
          .add(negOffsetWorld)
          .addScaledVector(slash.worldNormal, -sepOffset);

        const posVel = parentLinvel
          .clone()
          .add(new THREE.Vector3().crossVectors(parentAngvel, posOffsetWorld));
        const negVel = parentLinvel
          .clone()
          .add(new THREE.Vector3().crossVectors(parentAngvel, negOffsetWorld));

        const totalVol = result.positive.volume + result.negative.volume;
        const posShare = result.negative.volume / Math.max(totalVol, 1e-6);
        const negShare = result.positive.volume / Math.max(totalVol, 1e-6);
        posVel.addScaledVector(slash.worldNormal, sepSpeed * posShare);
        negVel.addScaledVector(slash.worldNormal, -sepSpeed * negShare);

        const kind = ent.kind;
        const parentQuat = ent.currQuat.clone();
        const parentPosSnapshot = ent.currPos.clone();
        const wasFixed = ent.isFixed;
        const baseMinY = ent.baseMinY;
        const supportId = ent.supportNodeId;

        let posFixed = false;
        let negFixed = false;
        if (wasFixed) {
          const posMinY = computeAssemblyWorldMinY(result.positive, posWorld, parentQuat);
          const negMinY = computeAssemblyWorldMinY(result.negative, negWorld, parentQuat);
          const supportNode = supportId ? this.supportNodes.get(supportId) : undefined;
          const canAnchorBase = !supportNode || supportNode.anchored;

          if (canAnchorBase) {
            if (posMinY <= baseMinY + 0.08 && posWorld.y < negWorld.y) {
              posFixed = true;
            } else if (negMinY <= baseMinY + 0.08 && negWorld.y < posWorld.y) {
              negFixed = true;
            }
          }
          if (supportNode && supportNode.intact) {
            supportNode.intact = false;
          }
        }

        slash.hitEntityIds.add(ent.id);
        this.removeSliceable(ent, 'slice');

        const kindLabel = kind === 'metal' ? 'Metal' : kind === 'wood' ? 'Timber' : 'Stone';
        const baseLabel = ent.label?.replace(/\s+fragment$/i, '') ?? kindLabel;
        const childPos = this.spawnVisualSliceable(
          result.positive,
          kind,
          posWorld,
          parentQuat,
          posFixed ? undefined : posVel,
          posFixed ? undefined : parentAngvel,
          !posFixed,
          posFixed,
          undefined,
          posDescs,
          posFixed ? ent.label : `${baseLabel} fragment`
        );
        const childNeg = this.spawnVisualSliceable(
          result.negative,
          kind,
          negWorld,
          parentQuat,
          negFixed ? undefined : negVel,
          negFixed ? undefined : parentAngvel,
          !negFixed,
          negFixed,
          undefined,
          negDescs,
          negFixed ? ent.label : `${baseLabel} fragment`
        );

        const sliceChildren: SliceableEntity[] = [];
        if (childPos) {
          this.inheritPlacement(ent, childPos);
          childPos.baseMinY = baseMinY;
          slash.hitEntityIds.add(childPos.id);
          sliceChildren.push(childPos);
        }
        if (childNeg) {
          this.inheritPlacement(ent, childNeg);
          childNeg.baseMinY = baseMinY;
          slash.hitEntityIds.add(childNeg.id);
          sliceChildren.push(childNeg);
        }
        if (sliceChildren.length > 0) {
          this.lineage.linkSplit(
            ent.id,
            sliceChildren.map((c) => ({ id: c.id, volume: c.assembly.volume })),
            'slice'
          );
          for (const listener of this.entitySplitListeners) {
            listener(ent, sliceChildren, 'slice');
          }
        }

        if (wasFixed && supportId) {
          collapsePositions.push(...this.evaluateSupportCollapse());
        }

        slash.hitsSoFar++;
        slash.castCounter.newPieces += 2;
        this.totalSlicesCount += 1;
        this.lastCastFragments = slash.castCounter.newPieces;
        frameSlices++;

        hits.push({
          kind,
          capPoints: result.capWorldPoints,
          seamSegments: result.seamWorldSegments,
          worldNormal: slash.worldNormal.clone(),
          slashDir: slash.slashDir.clone(),
          centerPos: parentPosSnapshot,
        });
      }
    }

    for (let i = this.activeSlashes.length - 1; i >= 0; i--) {
      if (this.activeSlashes[i].currDist >= this.activeSlashes[i].maxRange) {
        this.activeSlashes.splice(i, 1);
      }
    }

    if (frameSlices > 0) {
      this.lastGeometryExecMs = performance.now() - startMs;
    }

    return {
      hits,
      partialHits,
      collapsePositions,
      budgetExceeded,
      partialOnly: hits.length === 0 && partialOnly,
    };
  }

  private prepareStepSnapshot(secondaryImpacts: boolean): void {
    this.preImpactMotions.clear();
    for (const ent of this.movable) {
      if (ent.id === this.heldEntityId) continue;
      const sleeping = ent.body.isSleeping();
      if (sleeping && ent.sleepSynced) continue;
      ent.prevPos.copy(ent.currPos);
      ent.prevQuat.copy(ent.currQuat);
      if ((secondaryImpacts || this.actors) && !sleeping && ent.body.isDynamic()) {
        const velocity = ent.body.linvel();
        const speed = Math.hypot(velocity.x, velocity.y, velocity.z);
        if (speed >= (ent.isFragment ? Math.max(18, ent.assembly.boundingRadius * 22) : 13) &&
          !ent.body.isCcdEnabled()) ent.body.enableCcd(true);
        if (speed >= 0.8) {
          this.preImpactMotions.set(ent.id, speed >= CONFIG.impact.minSecondarySpeed
            ? { velocity, angular: ent.body.angvel(), center: ent.body.worldCom() }
            : { velocity });
        }
      }
    }
  }

  private finalizeWorldStep(cues: CollisionAudioCue[], secondaryImpacts: boolean): void {
    for (const ent of this.movable) {
      if (ent.id === this.heldEntityId) continue;
      const sleeping = ent.body.isSleeping();
      if (sleeping && ent.sleepSynced) continue;
      const t = ent.body.translation();
      const r = ent.body.rotation();
      ent.currPos.set(t.x, t.y, t.z);
      ent.currQuat.set(r.x, r.y, r.z, r.w);
      ent.sleepSynced = sleeping;
      if (ent.body.isCcdEnabled()) {
        if (sleeping) {
          ent.body.enableCcd(false);
        } else {
          const lv = ent.body.linvel();
          const ccdOff = ent.isFragment ? Math.max(10, ent.assembly.boundingRadius * 18) : 9;
          if (lv.x * lv.x + lv.y * lv.y + lv.z * lv.z < ccdOff * ccdOff) {
            ent.body.enableCcd(false);
          }
        }
      }
      if (sleeping) {
        ent.prevPos.copy(ent.currPos);
        ent.prevQuat.copy(ent.currQuat);
        this.syncEntityInterpolation(ent);
      }
    }

    const startedContacts: [number, number][] = [];
    this.eventQueue.drainCollisionEvents((handle1, handle2, started) => {
      if (!started || this.phaseParticipants.has(handle1) || this.phaseParticipants.has(handle2)) return;
      const e1 = this.colliderHandleToEntity.get(handle1);
      const e2 = this.colliderHandleToEntity.get(handle2);
      if ((e1 && e1.id === this.heldEntityId) || (e2 && e2.id === this.heldEntityId)) return;
      const target = e1 ?? e2;
      if (!target) return;
      const actorImpact = (!e1 || !e2) && this.actors && this.preImpactMotions.has(target.id)
        ? this.hitActorFromContact(target, e1 ? handle1 : handle2, e1 ? handle2 : handle1) : undefined;
      if (secondaryImpacts && startedContacts.length < 20 && e1 && e2 &&
        (this.canImpactAsDebris(e1) || this.canImpactAsDebris(e2))) {
        startedContacts.push([handle1, handle2]);
      }

      const v1 = e1 && !e1.isFixed ? e1.body.linvel() : { x: 0, y: 0, z: 0 };
      const v2 = e2 && !e2.isFixed ? e2.body.linvel() : { x: 0, y: 0, z: 0 };
      const relSpeed = actorImpact?.speed ?? Math.hypot(v1.x - v2.x, v1.y - v2.y, v1.z - v2.z);
      if (relSpeed > 1.3 && cues.length < 6) {
        cues.push({
          speed: relSpeed,
          position: actorImpact?.point ?? new THREE.Vector3().copy(target.body.translation()),
          kind: target.kind,
          volume: target.assembly.volume,
        });
      }
    });
    if (startedContacts.length) this.resolveDebrisContacts(startedContacts);
    if (this.simulationTick % 60 === 0) {
      for (const [pair, until] of this.actorImpactTicks) {
        if (until <= this.simulationTick) this.actorImpactTicks.delete(pair);
      }
    }
  }

  private hitActorFromContact(entity: SliceableEntity, sourceHandle: number, actorHandle: number):
    { speed: number; point: THREE.Vector3 } | undefined {
    const collider = this.world.getCollider(actorHandle);
    const actor = collider && this.actors?.fromCollider(collider, true);
    if (!actor || actor.frozen) return;
    const pair = `${entity.id}/${actor.key}`;
    if ((this.actorImpactTicks.get(pair) ?? 0) > this.simulationTick) return;
    const normal = new THREE.Vector3();
    const point = new THREE.Vector3();
    let deepest = Infinity;
    this.world.contactPair(this.world.getCollider(sourceHandle), collider, (manifold, flipped) => {
      for (let i = 0; i < manifold.numSolverContacts(); i++) {
        const distance = manifold.solverContactDist(i);
        if (distance >= deepest) continue;
        deepest = distance;
        point.copy(manifold.solverContactPoint(i));
        normal.copy(manifold.normal()).multiplyScalar(flipped ? -1 : 1);
      }
    });
    if (!Number.isFinite(deepest)) return;
    const contactVelocity = this.debrisVelocity(this.preImpactMotions.get(entity.id), point).sub(actor.vel);
    const speed = contactVelocity.dot(normal);
    if (speed <= 4.5) return;
    const mass = entity.body.mass();
    const transfer = THREE.MathUtils.clamp(mass / (mass + Math.max(1, collider.mass())), .055, .85);
    this.actorImpactTicks.set(pair, this.simulationTick + 12);
    normal.multiplyScalar(Math.min(24, speed * transfer));
    normal.y += transfer * 2.1;
    this.actors?.hit(actor, normal, Math.min(72, speed * transfer * 2.6), point,
      { kind: entity.isFragment && contactVelocity.y < -4 ? 'crushing' : 'impact' });
    return { speed, point };
  }

  private interpolateAllEntities(alpha: number): void {
    for (const ent of this.movable) {
      if (ent.sleepSynced) continue;
      ent.mesh.position.lerpVectors(ent.prevPos, ent.currPos, alpha);
      ent.mesh.quaternion.slerpQuaternions(ent.prevQuat, ent.currQuat, alpha);
    }
  }

  /**
   * Option A fixed real-time tick scheduler for Super Speed mixed-time mode.
   * Steps player & carried objects at real H = 1/60s while stepping Rapier at worldDt = H * s.
   */
  public stepRealTime(
    realDt: number,
    advanceActors: (realTickDt: number, worldTickDt: number) => number,
    secondaryImpacts = true,
    afterWorldStep?: (dt: number) => void
  ): { cues: CollisionAudioCue[]; ticksRun: number; worldDtLast: number } {
    const cues: CollisionAudioCue[] = [];
    this.fracturesRemaining = CONFIG.impact.fracturesPerFrame;
    const fixedRealDt = CONFIG.physics.fixedDt;
    this.realAccumulator += realDt;

    let ticksRun = 0;
    let worldDtLast = fixedRealDt * this.timeScale;
    while (this.realAccumulator >= fixedRealDt && ticksRun < CONFIG.physics.maxStepsPerFrame) {
      this.simulationTick++;
      this.world.propagateModifiedBodyPositionsToColliders();
      this.world.updateSceneQueries();
      this.stepPortalBefore?.(fixedRealDt);

      const scale = THREE.MathUtils.clamp(advanceActors(fixedRealDt, fixedRealDt * this.timeScale), 0, 1.0);
      this.timeScale = scale;
      this.realAccumulator -= fixedRealDt;
      ticksRun++;
      if (scale === 0) {
        this.simulationTick--;
        worldDtLast = 0;
        this.refreshSceneQueries();
        continue;
      }
      const worldDt = Math.max(0.00015, fixedRealDt * scale);
      worldDtLast = worldDt;

      this.world.propagateModifiedBodyPositionsToColliders();
      this.world.updateSceneQueries();
      this.stepWorldSystems?.(worldDt);
      this.prepareStepSnapshot(secondaryImpacts);

      this.world.timestep = worldDt;
      this.world.step(this.eventQueue, this.physicsHooks);
      this.worldStepSeconds += worldDt;

      this.finalizeWorldStep(cues, secondaryImpacts);
      this.stepPortalAfter?.(worldDt);
      afterWorldStep?.(worldDt);
    }

    if (this.realAccumulator > fixedRealDt * 2) {
      this.realAccumulator = fixedRealDt * 2;
    }
    this.interpolateAllEntities(Math.max(0, Math.min(1, this.realAccumulator / fixedRealDt)));
    return { cues, ticksRun, worldDtLast };
  }

  public step(
    realDt: number,
    beforeFixedStep?: (dt: number) => void,
    secondaryImpacts = true,
    afterFixedStep?: (dt: number) => void
  ): CollisionAudioCue[] {
    const cues: CollisionAudioCue[] = [];
    this.fracturesRemaining = CONFIG.impact.fracturesPerFrame;
    this.setDefaultTimestep();
    const scaledDt = realDt * this.timeScale;
    this.accumulator += scaledDt;

    const fixedDt = CONFIG.physics.fixedDt;
    let steps = 0;
    while (this.accumulator >= fixedDt && steps < CONFIG.physics.maxStepsPerFrame) {
      this.simulationTick++;
      this.stepPortalBefore?.(fixedDt);
      beforeFixedStep?.(fixedDt);
      this.stepWorldSystems?.(fixedDt);
      this.prepareStepSnapshot(secondaryImpacts);

      this.world.step(this.eventQueue, this.physicsHooks);
      this.worldStepSeconds += fixedDt;
      this.accumulator -= fixedDt;
      steps++;

      this.finalizeWorldStep(cues, secondaryImpacts);
      this.stepPortalAfter?.(fixedDt);
      afterFixedStep?.(fixedDt);
    }

    if (this.accumulator > fixedDt * 2) {
      this.accumulator = fixedDt * 2;
    }

    const alpha = Math.max(0, Math.min(1, this.accumulator / fixedDt));
    this.interpolateAllEntities(alpha);

    return cues;
  }

  private canImpactAsDebris(entity: SliceableEntity): boolean {
    return !!this.preImpactMotions.get(entity.id)?.angular
      && entity.impactGeneration <= CONFIG.impact.maxSecondaryDepth
      && this.simulationTick - entity.impactBornTick > 6;
  }

  private debrisVelocity(motion: PreImpactMotion | undefined, position: THREE.Vector3): THREE.Vector3 {
    const velocity = new THREE.Vector3();
    if (motion?.angular && motion.center) velocity.copy(motion.angular).cross(position.clone().sub(motion.center));
    return motion ? velocity.add(motion.velocity) : velocity;
  }

  private resolveDebrisContacts(pairs: [number, number][]): void {
    const resolved = new Set<string>();
    for (const [handleA, handleB] of pairs) {
      if (this.fracturesRemaining <= 0) break;
      const a = this.colliderHandleToEntity.get(handleA);
      const b = this.colliderHandleToEntity.get(handleB);
      if (!a || !b || a === b) continue;
      const pairKey = a.id < b.id ? `${a.id}:${b.id}` : `${b.id}:${a.id}`;
      if (resolved.has(pairKey)) continue;
      const colliderA = this.world.getCollider(handleA);
      const colliderB = this.world.getCollider(handleB);
      let deepest = Infinity;
      const normal = new THREE.Vector3();
      const point = new THREE.Vector3();
      this.world.contactPair(colliderA, colliderB, (manifold, flipped) => {
        for (let i = 0; i < manifold.numSolverContacts(); i++) {
          const distance = manifold.solverContactDist(i);
          if (distance >= deepest) continue;
          deepest = distance;
          // Normal points out of B when flipped, otherwise it points out of A.
          normal.copy(manifold.normal()).multiplyScalar(flipped ? 1 : -1);
          point.copy(manifold.solverContactPoint(i));
        }
      });
      if (!Number.isFinite(deepest)) continue;
      resolved.add(pairKey);
      const velocityA = this.debrisVelocity(this.preImpactMotions.get(a.id), point);
      const velocityB = this.debrisVelocity(this.preImpactMotions.get(b.id), point);
      const towardB = this.canImpactAsDebris(a) ? Math.max(0, -velocityA.dot(normal)) : 0;
      const towardA = this.canImpactAsDebris(b) ? Math.max(0, velocityB.dot(normal)) : 0;
      if (Math.max(towardA, towardB) < CONFIG.impact.minSecondarySpeed) continue;
      const aIsSource = towardB >= towardA;
      const source = aIsSource ? a : b;
      const target = aIsSource ? b : a;
      const width = source.assembly.max.clone().sub(source.assembly.min);
      const impactRes = this.resolveImpact({
        source: 'debris', collider: aIsSource ? colliderB : colliderA,
        position: point, normal: aIsSource ? normal : normal.negate(),
        velocity: aIsSource ? velocityA : velocityB, targetVelocity: aIsSource ? velocityB : velocityA,
        sourceMass: source.body.mass(), radius: THREE.MathUtils.clamp(Math.min(width.x, width.y, width.z) * 0.52, 0.18, 0.66),
        fresh: this.simulationTick - target.impactBornTick > 6, generation: source.impactGeneration,
      });
      if (impactRes.outcome === 'fracture' && impactRes.through && !source.isFixed && source.body.isDynamic()) {
        const dir = (aIsSource ? velocityA : velocityB).clone().normalize();
        const cur = source.body.linvel();
        const postProj = cur.x * dir.x + cur.y * dir.y + cur.z * dir.z;
        const keep = Math.max(postProj, impactRes.remainingSpeed * 0.78);
        if (keep > postProj + 0.5) {
          source.body.setLinvel(dir.multiplyScalar(keep), true);
        }
      }
    }
  }

  public getInterpolationAlpha(): number {
    return Math.min(1, this.accumulator / CONFIG.physics.fixedDt);
  }

  public getImpactTargetKey(collider: RAPIER.Collider): number {
    return this.colliderHandleToEntity.get(collider.handle)?.id ?? -collider.handle;
  }

  public takeImpactCues(): ImpactCue[] {
    if (!this.impactCues.length) return this.impactCues;
    const cues = this.impactCues;
    this.impactCues = [];
    return cues;
  }

  public resolveImpact(contact: ImpactContact): ImpactResult {
    const { collider, position, normal, velocity, sourceMass, source } = contact;
    const body = collider.parent();
    const target = this.colliderHandleToEntity.get(collider.handle);
    const material = target?.assembly.impactMaterial ?? target?.kind ?? 'concrete';
    const kind = material === 'wood' || material === 'metal' ? material : 'concrete';
    if (this.phaseParticipants.has(collider.handle) || (target && (target.id === this.heldEntityId || target.temporallyFrozen))) {
      return { outcome: 'contact', kind, speed: 0, strength: 0, remainingSpeed: 0, through: false };
    }
    const targetVelocity = contact.targetVelocity ?? velocityAtPoint(body, position);
    const inward = Math.max(0, -normal.dot(velocity));
    const speed = Math.max(0, inward + normal.dot(targetVelocity));
    const mass = body?.isDynamic() ? Math.max(0.001, body.mass()) : Infinity;
    const effectiveMass = Number.isFinite(mass) ? (sourceMass * mass) / (sourceMass + mass) : sourceMass;
    const energy = 0.5 * effectiveMass * speed * speed;
    const actor = this.actors?.fromCollider(collider);
    if (actor && contact.fresh && speed > 3 && source !== 'debris') {
      const transfer = sourceMass / (sourceMass + actor.scale * 4);
      this.actors?.hit(actor, velocity.clone().setLength(Math.min(24, speed * transfer * .54)),
        Math.min(75, speed * transfer * 1.7), position);
    }
    const result: ImpactResult = {
      outcome: 'contact', kind, speed, strength: THREE.MathUtils.clamp(speed / 55, 0, 1),
      remainingSpeed: Number.isFinite(mass) ? inward : 0, through: false,
    };
    let collapsePositions: THREE.Vector3[] = [];
    const fresh = contact.fresh && (!target || this.simulationTick - target.impactBornTick > CONFIG.impact.contactSeparationTicks);
    const allowFracture = contact.allowFracture !== false;

    if (allowFracture && target && fresh && inward > 1 && speed >= CONFIG.impact.minFractureSpeed) {
      const rotation = target.currQuat;
      const thickness = measureImpactThickness(contact, target.assembly.boundingRadius);
      const support = target.supportNodeId === undefined ? undefined : this.supportNodes.get(target.supportNodeId);
      const anchor = support?.intact ? (support.anchored ? 1.46 : 1.23) : 1.13;
      const resistance = impactResistance(material, thickness, target.assembly.volume, target.isFixed, anchor) *
        this.structuralResistance(target) / Math.max(.1, contact.destructionScale ?? 1);
      const patch = this.findImpactDamage(target, position);
      const cost = resistance * (1 - (patch?.amount ?? 0));
      const through = energy >= cost;
      const chip = target.isFixed && thickness > 0.55 && energy >= cost * 0.62;

      if ((through || chip) && this.fracturesRemaining > 0) {
        const direction = velocity.clone().normalize();
        const center = contact.center?.clone() ?? position.clone();
        if (contact.center) {
          // Center the breach on the swept capsule's path at the surface, even if the witness
          // is on its upper/lower lobe. The contact itself still drives effects and impulses.
          center.addScaledVector(direction, normal.dot(position.clone().sub(center)) / Math.min(-0.16, normal.dot(direction)));
        }
        const clearance = THREE.MathUtils.clamp((speed - 23) * 0.004, 0, 0.14);
        const plan = buildImpactFracture({
          assembly: target.assembly,
          position: target.currPos,
          rotation,
          fixed: target.isFixed && material !== 'glass',
          anchored: support?.anchored ?? true,
          trunkHit: target.assembly.isTreeLike && target.colliders[0]?.handle === collider.handle,
          direction, center,
          width: contact.radius + 0.24 + clearance,
          height: contact.radius + (contact.capsuleHalfHeight ?? 0) * Math.sqrt(Math.max(0, 1 - direction.y * direction.y))
            + 0.24 + clearance,
          depth: through ? undefined : Math.min(0.88, thickness * (0.29 + 0.29 * energy / cost)),
        });
        const fracture = plan && this.commitImpactFracture(target, plan, source === 'spatial-blue' ? null : contact,
          speed, energy, effectiveMass, through ? cost : cost * 0.54);
        if (plan && fracture) {
          result.outcome = 'fracture';
          result.strength = Math.max(0.38, result.strength);
          result.through = plan.through;
          result.remainingSpeed = plan.through ? fracture.remainingSpeed : 0;
          collapsePositions = fracture.collapsePositions;
        }
      }

      if (result.outcome !== 'fracture' && energy >= resistance * 0.27) {
        this.recordImpactDamage(target, position, patch, energy / resistance);
        result.outcome = 'damage';
      }
    }

    if (result.outcome !== 'fracture' && !actor && !contact.suppressPush && body?.isDynamic() && source !== 'debris' && speed > 0.12) {
      const transfer = (fresh ? 0.92 : 0.65) * (1 + CONFIG.materials[kind].restitution);
      const impulse = Math.min(effectiveMass * speed * transfer, mass * CONFIG.impact.maxDebrisSpeed);
      body.applyImpulseAtPoint(normal.clone().multiplyScalar(-impulse), position, true);
      if (impulse / mass > 8) body.enableCcd(true);
      result.remainingSpeed = Math.max(0, inward - impulse / sourceMass);
      if (result.outcome === 'contact') result.outcome = 'push';
    }

    // Light dynamic props should deflect cleanly at super speed instead of stopping a fast runner dead.
    if (source === 'speed' && Number.isFinite(mass) && mass <= 4.0 && speed >= 20) {
      const plowFloor = inward * (sourceMass / (sourceMass + mass)) * 0.85;
      if (result.remainingSpeed < plowFloor) {
        result.remainingSpeed = plowFloor;
      }
    }

    const audibleContact = (source === 'flight' || source === 'speed')
      && (result.outcome === 'push' ? speed >= 5.5 : speed >= 15);
    if (fresh && this.impactCues.length < 10
      && (result.outcome === 'fracture' || result.outcome === 'damage' || audibleContact)) {
      this.impactCues.push({
        source, outcome: result.outcome, kind, material,
        position: position.clone(), normal: normal.clone(), direction: velocity.clone().normalize(),
        strength: result.strength, collapsePositions,
      });
    }
    return result;
  }

  private impactLocalPoint(target: SliceableEntity, position: THREE.Vector3): THREE.Vector3 {
    return position.clone().sub(target.currPos).applyQuaternion(target.currQuat.clone().invert());
  }

  private findImpactDamage(target: SliceableEntity, position: THREE.Vector3) {
    if (!target.impactDamage) return undefined;
    const point = this.impactLocalPoint(target, position);
    return target.impactDamage.find((patch) => patch.center.distanceToSquared(point) < 0.85 ** 2);
  }

  private recordImpactDamage(
    target: SliceableEntity, position: THREE.Vector3, patch: { center: THREE.Vector3; amount: number } | undefined, ratio: number
  ): void {
    if (patch) {
      patch.amount = Math.min(0.57, patch.amount + ratio * 0.36);
      return;
    }
    target.impactDamage ??= [];
    if (target.impactDamage.length >= 3) target.impactDamage.shift();
    target.impactDamage.push({ center: this.impactLocalPoint(target, position), amount: Math.min(0.40, ratio * 0.36) });
  }

  private commitImpactFracture(
    target: SliceableEntity, plan: ImpactFracture, contact: ImpactContact | null,
    speed = 0, energy = 0, effectiveMass = 1, resistance = 0, failure?: { reason?: 'capacity' | 'hull' }
  ): { collapsePositions: THREE.Vector3[]; remainingSpeed: number; children: SliceableEntity[] } | null {
    const support = target.supportNodeId === undefined ? undefined : this.supportNodes.get(target.supportNodeId);
    let capacity = support?.impactCapacity ?? 0;
    let failedSupport = false;
    if (plan.severed && support?.intact) {
      let otherMembers = 0;
      for (const id of support.entityIds) {
        const member = this.entities.get(id);
        if (member?.isFixed && member !== target) otherMembers += member.assembly.volume;
      }
      capacity ||= otherMembers + target.assembly.volume;
      failedSupport = otherMembers < capacity * 0.48;
    }
    const unsupported = failedSupport ? this.unsupportedNodes(support?.id) : [];
    let collapseBodies = 0;
    for (const node of unsupported) {
      for (const id of node.entityIds) if (this.entities.get(id)?.isFixed) collapseBodies++;
    }
    const movingPieces = plan.pieces.filter((piece) => !piece.fixed).length;
    if (
      this.getDynamicBodyCount() - Number(!target.isFixed) + movingPieces + collapseBodies > CONFIG.slicer.maxDynamicBodies ||
      this.getActiveFragmentCount() - Number(target.isFragment) + plan.pieces.length > CONFIG.slicer.maxActiveFragments
    ) {
      if (failure) failure.reason = 'capacity';
      return null;
    }

    // Validate every hull before replacing the original. A failed or unclosed fracture
    // leaves the world untouched instead of substituting a collider through the opening.
    const colliderSets = plan.pieces.map((piece) =>
      createColliderDescsForAssembly(piece.assembly, target.kind, false, piece.fixed ? 180 : 64)
    );
    if (colliderSets.some((descs) => descs.length === 0)) {
      if (failure) failure.reason = 'hull';
      return null;
    }
    const rotation = target.currQuat;
    const position = target.currPos;
    const linear = new THREE.Vector3().copy(target.body.linvel());
    const angular = new THREE.Vector3().copy(target.body.angvel());
    const generation = contact ? (contact.generation ?? 0) + 1 : target.impactGeneration;
    const thrust = contact
      ? contact.normal.clone().negate().lerp(contact.velocity.clone().normalize(), 0.35).normalize()
      : new THREE.Vector3();
    const debris: { piece: SliceableEntity; scatter: THREE.Vector3; mass: number }[] = [];
    let debrisMass = 0;
    const netScatter = new THREE.Vector3();

    const spawnedChildren: SliceableEntity[] = [];
    const reason = plan.pieces.length ? 'fracture' : 'disintegrate';
    for (const [i, raw] of plan.pieces.entries()) {
      const scatter = raw.position.clone().sub(contact?.position ?? position);
      scatter.addScaledVector(thrust, -scatter.dot(thrust)).clampLength(0, 1.05).multiplyScalar(5.5);
      let piece: SliceableEntity | null;
      try {
        piece = this.spawnVisualSliceable(
          raw.assembly, target.kind, raw.position, rotation, undefined, undefined, true, raw.fixed,
          raw.fixed && !plan.severed ? target.supportNodeId : undefined, colliderSets[i],
          raw.fixed ? target.label : `${target.kind === 'metal' ? 'Metal' : target.kind === 'wood' ? 'Timber' : 'Stone'} fragment`
        );
      } catch {
        piece = null;
      }
      if (!piece) {
        for (const child of spawnedChildren) this.removeSliceable(child);
        if (failure) failure.reason = 'hull';
        return null;
      }
      this.inheritPlacement(target, piece);
      piece.structuralIntegrity = target.structuralIntegrity;
      piece.impactGeneration = raw.fixed ? target.impactGeneration : generation;
      piece.impactBornTick = this.simulationTick;
      spawnedChildren.push(piece);
      if (raw.fixed) continue;
      const mass = Math.max(0.001, piece.body.mass());
      debrisMass += mass;
      netScatter.addScaledVector(scatter, mass);
      debris.push({ piece, scatter, mass });
    }
    this.removeSliceable(target, reason);
    this.fracturesRemaining--;
    if (spawnedChildren.length > 0) {
      this.lineage.linkSplit(
        target.id,
        spawnedChildren.map((c) => ({ id: c.id, volume: c.assembly.volume })),
        'fracture',
        plan.leavesMissingMatter ? target.assembly.volume : undefined
      );
      for (const listener of this.entitySplitListeners) {
        listener(target, spawnedChildren, 'fracture');
      }
    }

    if (plan.severed && support?.intact) {
      support.impactCapacity = capacity;
      if (failedSupport) support.intact = false;
    }
    const collapsePositions = failedSupport ? this.evaluateSupportCollapse(unsupported, generation) : [];

    if (!contact) {
      for (const { piece } of debris) {
        const offset = piece.currPos.clone().sub(position);
        piece.body.setLinvel(angular.clone().cross(offset).add(linear), true);
        piece.body.setAngvel(angular, true);
      }
      this.refreshSceneQueries();
      return { collapsePositions, remainingSpeed: 0, children: spawnedChildren };
    }

    const work = Math.min(energy * 0.94, resistance * 0.70);
    const speedAfterFracture = Math.sqrt(Math.max(0, speed * speed - 2 * work / effectiveMass));
    // A physical debris collision was already solved by Rapier. Its pieces inherit
    // that velocity with only a small extra separation kick.
    const launchSpeed = Math.min(CONFIG.impact.maxDebrisSpeed, contact.source === 'debris'
      ? speedAfterFracture * 0.09
      : speedAfterFracture * (contact.sourceMass / (contact.sourceMass + debrisMass)) * 1.12);
    if (debrisMass > 0) netScatter.divideScalar(debrisMass);
    for (const { piece, scatter, mass } of debris) {
      const offset = piece.currPos.clone().sub(position);
      const spread = scatter.sub(netScatter);
      const pieceVel = angular.clone().cross(offset).add(linear)
        .addScaledVector(thrust, launchSpeed).addScaledVector(spread, Math.min(1, launchSpeed * 0.24));
      const ccdSpeed = Math.max(15, piece.assembly.boundingRadius * 28);
      if (pieceVel.lengthSq() > ccdSpeed * ccdSpeed && piece.assembly.boundingRadius < 1.35) {
        piece.body.enableCcd(true);
      }
      piece.body.setLinvel(pieceVel, true);
      piece.body.setAngvel(spread.clone().cross(thrust)
        .multiplyScalar(0.58 / Math.sqrt(Math.max(0.4, mass))).add(angular).clampLength(0, 11), true);
    }

    this.world.updateSceneQueries();
    const energyLoss = speed - speedAfterFracture;
    const momentumLoss = debrisMass * launchSpeed * Math.max(0, -thrust.dot(contact.normal)) / contact.sourceMass;
    const remainingSpeed = Math.max(0, -contact.velocity.dot(contact.normal) - energyLoss - momentumLoss);
    return { collapsePositions, remainingSpeed, children: spawnedChildren };
  }

  public applyLandingPressure(position: THREE.Vector3, strength: number, excludedBody?: RAPIER.RigidBody | null): void {
    const radius = 3.1;
    const nearby = new Map<number, RAPIER.RigidBody>();
    const direction = new THREE.Vector3();
    this.world.intersectionsWithShape(position, { x: 0, y: 0, z: 0, w: 1 }, new RAPIER.Ball(radius), (collider) => {
      const body = collider.parent();
      if (body && body.handle !== excludedBody?.handle) nearby.set(body.handle, body);
      return nearby.size < 10;
    }, RAPIER.QueryFilterFlags.ONLY_DYNAMIC | RAPIER.QueryFilterFlags.EXCLUDE_SENSORS);
    for (const body of nearby.values()) {
      direction.copy(body.worldCom()).sub(position);
      const distance = direction.length();
      if (distance >= radius) continue;
      direction.y = Math.max(0.24, direction.y + 0.28);
      direction.normalize().multiplyScalar(Math.min(58, body.mass() * 4.8) * strength * (1 - distance / radius));
      body.applyImpulse(direction, true);
    }
  }
}
