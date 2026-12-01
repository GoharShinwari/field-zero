import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Arena } from './arena';
import { CONFIG, type MatterSettings } from './config';
import { applyBoundedImpulse } from './forces';
import { fuseTouchingBodies, fusionCandidate, separateFusedBody } from './matterFusion';
import type { VisualAssembly } from './meshSlicer';
import type { EntityRef, LineageRecord } from './lineage';
import type { MaterialStateRegistry } from './materialState';
import type { PhysicsRegistry, SliceableEntity } from './physics';
import type { PlayerController } from './player';
import { aimAtWorld, collisionPosesOverlap, findPoseObstruction, AssemblyGhosts, poseBlocked } from './restorationGeometry';
import { getBaselineTerrainHeight, getTerrainHeight } from './terrain';
import type { WaterFlowSystem } from './waterFlow';
import { formFromTerrain, formObject, horizontalMatterAim, lowestPoint, MATTER_COLORS, MATTER_MODES,
  MATTER_TECHNIQUES, terrainForm, type MatterMode, type TerrainForm } from './matterShapes';
import { regionAt } from './worldLayout';

const MAX_ROOTS = 8;
const GOLD = 0xffd589;
const BLOCKED = 0xff7b62;
type RepairPlan = {
  root: LineageRecord;
  live?: SliceableEntity;
  descendants: number[];
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  reason?: string;
  movingDebris?: boolean;
  blockingEntity?: SliceableEntity;
};
type LinkedRepair = { survivors: Set<number>; supports: Set<string> };

export class MatterReconstruction {
  public power?: import('./combatRules').PowerGate;
  public onAreaHeal?: (center: THREE.Vector3, radius: number) => number;
  public onMend?: (actor: import('./actorInteractions').PhysicalActor | undefined) => boolean;
  public authorizeContact?: (commit: () => boolean) => boolean;
  public mode: MatterMode = 'Reconstruction';
  private techniqueIndex = 0;
  public get technique(): string { return MATTER_TECHNIQUES[this.mode][this.techniqueIndex]; }
  public get terrainMode(): boolean { return this.mode === 'Reconstruction' && this.technique === 'Terrain'; }
  public get activeCast(): boolean { return !!(this.gesture || this.primaryHeld || this.areaHeld || this.wave || this.field); }
  public get controlHint(): string {
    if (this.technique === 'Ground Eruption') return 'Aim at dry ground · LMB / Q erupt';
    if (this.technique === 'Fusion') return 'LMB select / fuse / separate · RMB clear';
    if (this.technique === 'Mend') return 'LMB mend nearby actor · Q mend self';
    if (this.mode === 'Wave' || this.mode === 'Field') return 'LMB or Q to cast';
    if (this.mode === 'Reconstruction') {
      if (this.technique === 'Relocate') return 'LMB select / place';
      return this.areaHeld ? 'Release Q to rebuild' : 'Q Area · Shift+Q World';
    }
    if (this.mode === 'Reshaping') return 'LMB apply shape';
    return 'LMB Target · Q Area';
  }
  private primaryHeld = false;
  private areaHeld = false;
  private action?: 'target' | 'area';
  private interval = 0;
  private relocation?: { id: number; generation: number };
  private fusionSelection?: EntityRef;
  private groundPreview?: { point: THREE.Vector3; direction: THREE.Vector3; form: TerrainForm;
    radius: number; height: number; revision: number; shape: ReturnType<typeof formFromTerrain> };
  private shapePreview?: { ref: EntityRef; source: THREE.Vector3; rotation: THREE.Quaternion; form: TerrainForm; yaw: number; shape: ReturnType<typeof formObject> };
  private wave?: {
    origin: THREE.Vector3; forward: THREE.Vector3; distance: number; next: number;
    range: number; radius: number; speed: number; technique: string; visited: Set<number>;
  };
  private field?: { center: THREE.Vector3; radius: number; technique: string };
  private readonly braced = new Set<SliceableEntity>();
  private valleyWork?: { terrain: { x: number; z: number }[]; roots: number[]; radius: number; blocked: number; restored: number };
  private valleyArmed = false;
  private readonly waveLine: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  private readonly profileLines: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  public gesture: 'target' | 'area' | undefined;
  public count = 0;
  public eligible = 0;
  public label = '';
  public reason = '';
  private lockedId?: number;
  private lockedTerrain?: THREE.Vector3;
  private plans: RepairPlan[] = [];
  private batch?: { ids: number[]; repaired: number; failed: number; waiting: number[]; reason?: string;
    passStart: number; valley?: boolean; movingDebris?: boolean; debrisRetries?: number };
  private terrainRequest?: THREE.Vector3;
  private readonly ghosts: AssemblyGhosts;
  private readonly returning: AssemblyGhosts;
  private returnAnimation?: { center: THREE.Vector3; leaves: { id: number; assembly: VisualAssembly;
    pos: THREE.Vector3; quat: THREE.Quaternion }[] };
  private readonly footprint: THREE.LineLoop<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  private readonly threads: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  private readonly threadPoints = new Float32Array(24 * 6);
  private threadsAge = 1;
  private previewInterval = 0;
  private resultAge = 0;
  private result = '';
  private resultFailed = false;
  public get warning(): string { return this.resultFailed && this.resultAge > 0 ? this.result : ''; }

  constructor(scene: THREE.Scene, private readonly physics: PhysicsRegistry, private readonly player: PlayerController,
    private readonly arena: Arena, private readonly materials: MaterialStateRegistry, private readonly water: WaterFlowSystem,
    private readonly settings: () => MatterSettings, private readonly cue: (ok: boolean, mode?: MatterMode) => void,
    private readonly reducedEffects: () => boolean,
    private readonly dust?: (point: THREE.Vector3, volume: number, kind: SliceableEntity['kind']) => void) {
    this.ghosts = new AssemblyGhosts(scene, GOLD, 0.42);
    this.returning = new AssemblyGhosts(scene, GOLD, 0.25);
    const ring = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(64 * 3), 3));
    this.footprint = new THREE.LineLoop(ring, new THREE.LineBasicMaterial({ color: GOLD, transparent: true, opacity: 0.8 }));
    this.footprint.frustumCulled = false;
    this.footprint.visible = false;
    const lines = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(this.threadPoints, 3));
    this.threads = new THREE.LineSegments(lines, new THREE.LineBasicMaterial({
      color: GOLD, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    this.threads.frustumCulled = false;
    this.threads.visible = false;
    const front = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(25 * 3), 3));
    this.waveLine = new THREE.Line(front, new THREE.LineBasicMaterial({ color: GOLD, transparent: true, opacity: .9 }));
    this.waveLine.frustumCulled = false;
    this.waveLine.visible = false;
    const profile = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(480 * 3), 3));
    this.profileLines = new THREE.LineSegments(profile, new THREE.LineBasicMaterial({ color: MATTER_COLORS.Reshaping, transparent: true, opacity: .48 }));
    this.profileLines.frustumCulled = false;
    this.profileLines.visible = false;
    scene.add(this.footprint, this.threads, this.waveLine, this.profileLines);
  }

  public cycleMode(direction = 1): void {
    this.abort();
    this.mode = MATTER_MODES[(MATTER_MODES.indexOf(this.mode) + MATTER_MODES.length + direction) % MATTER_MODES.length];
    this.techniqueIndex = this.mode === 'Disassembly' ? 1 : 0;
    this.resultAge = 0;
  }

  public cycleTechnique(direction: number): void {
    this.abort();
    const count = MATTER_TECHNIQUES[this.mode].length;
    this.techniqueIndex = (this.techniqueIndex + direction + count) % count;
    this.resultAge = 0;
  }

  public pressPrimary(): void {
    if (this.technique === 'Fusion') { this.applyFusion(); return; }
    if (this.technique === 'Mend') { this.mend(false); return; }
    if (this.mode === 'Reconstruction' && this.technique !== 'Relocate') {
      this.begin('target');
      return;
    }
    if (this.power && this.power() === undefined) return;
    this.primaryHeld = true;
    this.action = 'target';
  }

  public releasePrimary(): void {
    this.primaryHeld = false;
    if (this.mode === 'Reconstruction' && this.technique !== 'Relocate') this.release('target');
  }

  public pressArea(wholeValley = false): void {
    if (!wholeValley && this.technique === 'Mend') { this.mend(true); return; }
    if (this.technique === 'Fusion') return;
    if (this.mode === 'Reconstruction') {
      if (wholeValley) this.valleyArmed = !this.power || this.power(2.5) !== undefined;
      else if (this.technique === 'Object') this.begin('area');
      else if (this.technique === 'Terrain') this.begin('target');
      return;
    }
    if (this.power && this.power(1.4) === undefined) return;
    this.areaHeld = true;
    this.action = 'area';
  }

  public releaseArea(): void {
    this.areaHeld = false;
    if (this.valleyArmed) {
      this.valleyArmed = false;
      this.startValleyRepair();
    } else if (this.mode === 'Reconstruction') {
      this.release(this.terrainMode ? 'target' : 'area');
    }
  }

  public begin(gesture: 'target' | 'area'): void {
    if (this.gesture || this.batch || this.terrainRequest) return;
    this.physics.refreshSceneQueries();
    this.gesture = gesture;
    this.resultAge = 0;
    if (gesture === 'target') {
      if (this.terrainMode) this.lockedTerrain = this.terrainAim() ?? undefined;
      else this.lockedId = this.targetRoot()?.ref.id;
    }
    this.refreshPreview();
  }

  public release(gesture: 'target' | 'area'): void {
    if (this.gesture !== gesture) return;
    this.physics.refreshSceneQueries();
    this.refreshPreview();
    if (this.power && this.power(Math.min(3, .85 + this.plans.length * .15)) === undefined) {
      this.cancel();
      return;
    }
    if (gesture === 'target' && this.terrainMode && this.lockedTerrain) {
      this.terrainRequest = this.lockedTerrain.clone();
    } else if (this.plans.length) {
      this.batch = { ids: this.plans.map(({ root }) => root.ref.id), repaired: 0, failed: 0, waiting: [], passStart: 0 };
      const p0 = this.plans[0]?.pos;
      if (p0) this.onAreaHeal?.(p0, this.settings().radius * 1.4);
    } else {
      const aimHit = aimAtWorld(this.physics, this.player, this.settings().range);
      const healed = aimHit.point ? (this.onAreaHeal?.(aimHit.point, this.settings().radius * 1.35) ?? 0) : 0;
      if (healed > 0) this.finish(`Restored ${healed} actor${healed > 1 ? 's' : ''}`, true);
      else this.finish(this.reason || 'No repair target', false);
    }
    this.cancel();
  }

  public cancel(): void {
    this.gesture = undefined;
    this.lockedId = undefined;
    this.lockedTerrain = undefined;
    this.plans = [];
    this.ghosts.clear();
    this.footprint.visible = false;
    this.fusionSelection = undefined;
  }

  public abort(): void {
    this.cancel();
    this.batch = undefined;
    this.terrainRequest = undefined;
    this.primaryHeld = this.areaHeld = this.valleyArmed = false;
    this.action = undefined;
    this.interval = 0;
    this.wave = this.field = this.valleyWork = undefined;
    this.relocation = this.shapePreview = this.groundPreview = undefined;
    this.clearBraces();
    this.waveLine.visible = this.profileLines.visible = false;
    this.returnAnimation = undefined;
    this.returning.clear();
    this.threadsAge = 1;
    this.threads.visible = false;
  }

  public reset(): void {
    this.abort();
    this.mode = 'Reconstruction';
    this.techniqueIndex = 0;
    this.resultAge = 0;
    this.count = this.eligible = 0;
    this.label = this.reason = '';
    this.threads.visible = false;
  }

  public update(dt: number): void {
    this.resultAge = Math.max(0, this.resultAge - dt);
    this.threadsAge += dt;
    if (this.returnAnimation) {
      if (this.threadsAge >= .43 || this.reducedEffects()) {
        this.returnAnimation = undefined;
        this.returning.clear();
      } else {
        const { center, leaves } = this.returnAnimation;
        const t = THREE.MathUtils.smoothstep(this.threadsAge, 0, .43);
        this.returning.update(leaves.map((leaf) => ({ ...leaf, pos: leaf.pos.clone().lerp(center, t) })));
      }
    }
    this.threads.visible = !this.reducedEffects() && this.threadsAge < 0.72;
    if (this.threads.visible) {
      const position = this.threads.geometry.getAttribute('position');
      const t = Math.min(1, dt * (2.6 + this.threadsAge * 11));
      for (let i = 0; i < this.threads.geometry.drawRange.count; i += 2) {
        position.setXYZ(i,
          THREE.MathUtils.lerp(position.getX(i), position.getX(i + 1), t),
          THREE.MathUtils.lerp(position.getY(i), position.getY(i + 1), t),
          THREE.MathUtils.lerp(position.getZ(i), position.getZ(i + 1), t));
      }
      position.needsUpdate = true;
      this.threads.material.opacity = (1 - this.threadsAge / 0.72) * 0.96;
    }
    this.previewInterval -= dt;
    if (this.previewInterval > 0) return;
    this.previewInterval = 0.1;
    if (this.mode === 'Reconstruction' && this.technique !== 'Relocate') this.refreshPreview();
    else this.refreshToolPreview();
    if (this.resultAge > 0 && !this.gesture) this.reason = this.result;
  }

  private targetRoot(): LineageRecord | undefined {
    const { ray, hit } = aimAtWorld(this.physics, this.player, this.settings().range);
    const target = this.physics.getEntityByCollider(hit?.collider);
    if (target) return this.physics.lineage.getRootRecord(target.id);
    let best: LineageRecord | undefined;
    let nearest = hit?.timeOfImpact ?? this.settings().range;
    // Cap exact tests after broad-phase rejection. The authored roots serve as the tombstone index.
    const candidates = [];
    const eye = this.player.getEyePosition();
    const direction = new THREE.Vector3().copy(ray.dir);
    for (const root of this.physics.lineage.values()) {
      if (root.alive || !this.eligibleRoot(root) || !root.assembly || !root.colliderDescs) continue;
      const { pos, quat } = this.pose(root);
      if (pos.distanceTo(eye) > this.settings().range) continue;
      const radius = root.assembly.boundingRadius;
      const offset = pos.clone().sub(ray.origin);
      const along = offset.dot(direction);
      if (along < -radius || along - radius >= nearest ||
        offset.addScaledVector(direction, -along).lengthSq() > radius * radius) continue;
      candidates.push({ root, pos, quat, along: along - radius });
    }
    candidates.sort((a, b) => a.along - b.along || a.root.ref.id - b.root.ref.id);
    for (const { root, pos, quat } of candidates.slice(0, 24)) {
      for (const desc of root.colliderDescs!) {
        const offset = new THREE.Vector3().copy(desc.translation).applyQuaternion(quat).add(pos);
        const rotation = new THREE.Quaternion().copy(desc.rotation).premultiply(quat);
        const distance = desc.shape.castRay(ray, offset, rotation, nearest, true);
        if (distance >= 0 && distance < nearest) {
          nearest = distance;
          best = root;
        }
      }
    }
    if (!best) return undefined;
    const line = new THREE.Vector3().copy(ray.origin).addScaledVector(direction, nearest).sub(eye);
    const length = line.length();
    if (length > 0.1 && this.physics.world.castRay(new RAPIER.Ray(eye, line.divideScalar(length)),
      length - 0.08, true, undefined, undefined, this.player.getCollider(), this.player.getBody())) return undefined;
    return best;
  }

  private terrainAim(): THREE.Vector3 | null {
    const aim = aimAtWorld(this.physics, this.player, this.settings().range);
    return aim.hit && this.physics.isTerrain(aim.hit.collider) ? aim.point : null;
  }

  private eligibleRoot(root: LineageRecord): boolean {
    return root.fusionOwner === undefined && root.rootId === root.ref.id &&
      (root.origin === 'authored' || root.origin === 'spawned' || root.origin === 'sandbox' ||
      root.origin === 'fusion' && !!root.fusionMembers ||
      root.origin === 'formation' && !!root.terrainSource && !root.terrainSource.reclaimed) && !root.isFragment;
  }

  private applyFusion(): void {
    const { hit, entity } = this.aimed();
    if (!entity || !hit || hit.timeOfImpact > this.player.orbitDist + 11) {
      this.finish('Aim at a nearby loose object', false);
      return;
    }
    const first = this.physics.resolveEntityRef(this.fusionSelection);
    if (!first && !this.physics.lineage.get(entity.id)?.fusionMembers) {
      if (!fusionCandidate(this.physics, entity)) { this.finish('Choose an intact loose object', false); return; }
      this.fusionSelection = this.physics.getEntityRef(entity);
      this.finish(`Selected ${entity.label ?? entity.kind} · touch a second object to it`, true);
      return;
    }
    if (entity === first) {
      this.fusionSelection = undefined;
      this.finish('Fusion selection cleared', true);
      return;
    }
    const apply = (): boolean => {
      const result = first ? fuseTouchingBodies(this.physics, first, entity) : separateFusedBody(this.physics, entity);
      if ('error' in result) { this.finish(result.error, false); return false; }
      this.fusionSelection = undefined;
      this.trace(entity.currPos, Math.min(3.2, entity.assembly.boundingRadius), MATTER_COLORS.Structure);
      this.finish(first ? 'Compound assembly fused' : 'Original components separated', true);
      return true;
    };
    if (this.authorizeContact) this.authorizeContact(apply);
    else apply();
  }

  private mend(self: boolean): void {
    const hit = !self ? aimAtWorld(this.physics, this.player, 3.1).hit : null;
    const actor = hit ? this.physics.actors?.fromCollider(hit.collider) : undefined;
    if (!self && !actor) { this.finish('Aim at a nearby actor', false); return; }
    const apply = () => !!this.onMend?.(actor);
    const restored = this.authorizeContact ? this.authorizeContact(apply) : apply();
    if (restored) this.trace(actor?.pos ?? this.player.getCenterPos(), .9, MATTER_COLORS.Reconstruction);
    this.finish(restored ? `${actor?.label ?? 'Your body'} restored` : 'Healing unavailable', restored);
  }

  private pose(root: LineageRecord) {
    const authored = root.isFixed || this.settings().useOriginalPose;
    return { pos: authored ? root.originalPos : root.lastIntactPos, quat: authored ? root.originalQuat : root.lastIntactQuat };
  }

  private damaged(entity: SliceableEntity): boolean {
    const state = this.materials.getState(entity.id);
    return this.settings().repairMaterials && (entity.structuralIntegrity !== undefined || !!entity.impactDamage?.length || !!state &&
      (state.burning || state.char > 0.01 || state.heat > 0.05 || state.moisture > 0.05 ||
        state.charge > 0.05 || state.burnDamageAccum > 0.01));
  }

  private plan(root: LineageRecord, destination?: THREE.Vector3, linked?: LinkedRepair): RepairPlan {
    const live = this.physics.entities.get(root.ref.id);
    const pose = live ? { pos: live.currPos, quat: live.currQuat } : this.pose(root);
    const result: RepairPlan = { root, live, descendants: [], ...pose };
    if (destination && root.assembly && !live && !root.isFixed) {
      result.pos = destination.clone();
      result.pos.y += .035 - lowestPoint(root.assembly, pose.quat);
    }
    const held = this.physics.getHeldEntityId();
    if (!this.eligibleRoot(root) || !root.assembly) result.reason = 'This material has no repairable root';
    else if (live) {
      if (held === live.id || live.temporallyFrozen) result.reason = 'Object is under active control';
      else if (!this.damaged(live)) result.reason = 'Object is already intact';
    } else {
      result.descendants = this.physics.lineage.collectLiveDescendants(root.ref.id);
      if (!root.colliderDescs?.length) result.reason = 'The original shape is unavailable';
      else if (result.descendants.some((id) => {
        const entity = this.physics.entities.get(id);
        return !entity || entity.temporallyFrozen || id === held ||
          (!entity.isFixed && !entity.body.isDynamic());
      })) result.reason = 'A fragment is under active control';
      else if (this.settings().requireFragments && result.descendants.reduce((share, id) =>
        share + (this.physics.lineage.get(id)?.volumeShare ?? 0), 0) < 0.985) result.reason = 'Original fragments are missing';
      else if (!root.isFixed && this.physics.getDynamicBodyCount() >= CONFIG.slicer.maxDynamicBodies &&
        !result.descendants.some((id) => !this.physics.entities.get(id)?.isFixed)) result.reason = 'Dynamic body limit reached';
      else if (!this.foundationsReady(root, linked?.supports)) result.reason = 'Restore the foundation or supports first';
      else {
        const ignored = linked?.survivors ?? new Set(result.descendants);
        const construction = root.earthStroke;
        const blockedBy = findPoseObstruction(this.physics, root.colliderDescs, result.pos, result.quat, ignored,
          root.isFixed ? .08 : .04, construction ? (collider) => {
            if (this.physics.isTerrain(collider)) return false;
            const entity = this.physics.getEntityByCollider(collider);
            const neighbor = entity?.isFixed ? this.physics.lineage.get(entity.id) : undefined;
            return !neighbor || !this.sharesEarthSeam(root, neighbor);
          } : undefined) ??
          (construction ? findPoseObstruction(this.physics, root.colliderDescs, result.pos, result.quat,
            ignored, construction.burialDepth, (collider) => this.physics.isTerrain(collider)) : undefined);
        if (blockedBy) {
          const object = this.physics.getEntityByCollider(blockedBy);
          result.blockingEntity = object;
          const owner = object && this.physics.lineage.get(object.id);
          result.movingDebris = !!(root.isFixed && object && owner && owner.rootId !== object.id && object.body.isDynamic() &&
            !object.body.isSleeping() && !object.temporallyFrozen);
          result.reason = blockedBy.handle === this.player.getCollider()?.handle ? 'Step clear of the restore area'
            : object?.label ? `Restore blocked by ${object.label.toLowerCase()}`
              : this.physics.isTerrain(blockedBy) ? 'Restore blocked by terrain' : 'Restore position is obstructed';
        }
      }
    }
    return result;
  }

  private sharesEarthSeam(left: LineageRecord, right: LineageRecord): boolean {
    return left.earthStroke?.seamWith === right.ref.id || right.earthStroke?.seamWith === left.ref.id ||
      left.earthStroke?.seamIds?.includes(right.ref.id) === true || right.earthStroke?.seamIds?.includes(left.ref.id) === true;
  }

  private foundationsReady(root: LineageRecord, staged?: ReadonlySet<string>): boolean {
    const node = this.physics.getSupportNode(root.supportNodeId);
    if (root.supportNodeId && !node) return false;
    if (node && !node.anchored) {
      return node.supportSets.some((set) => set.every((id) => staged?.has(id) || this.physics.getSupportNode(id)?.intact));
    }
    if (!root.isFixed) return true;
    if (root.origin === 'formation') {
      return getTerrainHeight(root.originalPos.x, root.originalPos.z) >= root.baseMinY - .55;
    }
    const origin = root.originalPos;
    const radius = Math.min(root.assembly?.boundingRadius ?? 0, 3) * 0.65;
    for (const [dx, dz] of [[0, 0], [-radius, 0], [radius, 0], [0, -radius], [0, radius]]) {
      const x = origin.x + dx, z = origin.z + dz;
      const baseline = getBaselineTerrainHeight(x, z);
      if (root.baseMinY < baseline + 2 && getTerrainHeight(x, z) < baseline - 0.3) return false;
    }
    return true;
  }

  private planLinkedRepair(first: RepairPlan, queued: ReadonlySet<number>): RepairPlan[] | undefined {
    if (!first.root.isFixed || !first.root.supportNodeId || !first.blockingEntity) return;
    const roots = [first.root];
    const linked: LinkedRepair = { survivors: new Set(first.descendants), supports: new Set([first.root.supportNodeId]) };
    let repairBySupport: Map<string, LineageRecord> | undefined;
    for (let additions = 0; additions < MAX_ROOTS; additions++) {
      const plans = roots.map((root) => this.plan(root, undefined, linked));
      const blocked = plans.find((plan) => plan.reason);
      if (!blocked) {
        const poses = plans.map((plan) => ({ ...plan, colliders: plan.root.colliderDescs! }));
        const separated = poses.every((pose, i) => poses.slice(0, i).every((other) =>
          this.sharesEarthSeam(pose.root, other.root) || !collisionPosesOverlap(pose, other, .08)));
        return separated ? plans : undefined;
      }
      const blocker = blocked.blockingEntity;
      if (!blocker?.body.isDynamic() || blocker.temporallyFrozen || blocker.id === this.physics.getHeldEntityId()) return;
      const record = this.physics.lineage.get(blocker.id);
      const root = record && this.physics.lineage.get(record.rootId);
      if (!root?.isFixed || root.alive || !root.supportNodeId || !queued.has(root.ref.id) ||
          roots.includes(root) || roots.length >= MAX_ROOTS) return;

      const group: LineageRecord[] = [];
      if (!this.foundationsReady(root, linked.supports)) {
        repairBySupport ??= this.indexQueuedSupports(queued);
        const supports = this.linkedSupportRoots(root, repairBySupport, linked.supports,
          MAX_ROOTS - roots.length - 1, new Set());
        if (!supports) return;
        group.push(...supports);
      }
      group.push(root);
      for (const member of group) {
        roots.push(member);
        linked.supports.add(member.supportNodeId!);
        for (const id of this.physics.lineage.collectLiveDescendants(member.ref.id)) linked.survivors.add(id);
      }
    }
    return undefined;
  }

  private indexQueuedSupports(queued: ReadonlySet<number>): Map<string, LineageRecord> {
    const indexed = new Map<string, LineageRecord>();
    for (const id of queued) {
      const root = this.physics.lineage.get(id);
      if (root?.isFixed && !root.alive && root.supportNodeId && root.colliderDescs?.length &&
          this.eligibleRoot(root) && !indexed.has(root.supportNodeId)) indexed.set(root.supportNodeId, root);
    }
    return indexed;
  }

  private linkedSupportRoots(root: LineageRecord, indexed: ReadonlyMap<string, LineageRecord>, staged: ReadonlySet<string>,
    limit: number, visiting: ReadonlySet<string>): LineageRecord[] | undefined {
    if (this.foundationsReady(root, staged)) return [];
    const node = this.physics.getSupportNode(root.supportNodeId);
    if (!node || node.anchored || limit < 1 || visiting.has(node.id)) return;
    const ancestors = new Set(visiting).add(node.id);
    for (const supportSet of node.supportSets) {
      const group: LineageRecord[] = [];
      const available = new Set(staged);
      for (const dependency of supportSet) {
        if (available.has(dependency) || this.physics.isSupportNodeIntact(dependency)) continue;
        const support = indexed.get(dependency);
        if (!support || group.length >= limit) break;
        const prerequisites = this.linkedSupportRoots(support, indexed, available, limit - group.length - 1, ancestors);
        if (!prerequisites) break;
        for (const member of prerequisites) {
          group.push(member);
          available.add(member.supportNodeId!);
        }
        group.push(support);
        available.add(dependency);
      }
      if (supportSet.every((id) => available.has(id) || this.physics.isSupportNodeIntact(id))) return group;
    }
    return undefined;
  }

  private terrainReason(point: THREE.Vector3, radius: number, remote = false): string | undefined {
    if (!remote && point.distanceTo(this.player.getEyePosition()) > this.settings().range) return 'Terrain is out of range';
    if (!this.arena.hasDirtyTerrainAt(point.x, point.z, radius)) return 'Terrain is already at baseline';
    for (const root of this.physics.lineage.values()) {
      const source = root.terrainSource;
      if (!source || source.reclaimed || Math.hypot(point.x - source.x, point.z - source.z) > radius + source.radius) continue;
      if (root.alive || this.physics.lineage.collectLiveDescendants(root.ref.id).length) {
        return 'A live formation draws matter from this patch';
      }
    }
    return this.arena.terrainRepairBlocker(point.x, point.z, radius, this.player.getCollider());
  }

  private refreshPreview(): void {
    this.plans = [];
    this.footprint.visible = false;
    this.count = this.eligible = 0;
    this.label = this.reason = '';
    const radius = this.settings().radius;
    if (this.gesture === 'area') {
      const target = this.targetRoot();
      const aimed = this.aimed();
      const center = target && !target.alive && !aimed.entity ? this.pose(target).pos :
        aimed.point ?? this.player.getFeetPosition();
      const candidates: { root: LineageRecord; distance: number }[] = [];
      const nearbyLeaves = new Map<number, number>();
      for (const entity of this.physics.entities.values()) {
        const record = this.physics.lineage.get(entity.id);
        if (!record || record.rootId === entity.id) continue;
        const distance = entity.currPos.distanceTo(center);
        if (distance <= radius && distance < (nearbyLeaves.get(record.rootId) ?? Infinity)) {
          nearbyLeaves.set(record.rootId, distance);
        }
      }
      for (const root of this.physics.lineage.values()) {
        if (!this.eligibleRoot(root)) continue;
        const live = this.physics.entities.get(root.ref.id);
        if (live && !this.damaged(live)) continue;
        const distance = Math.min(center.distanceTo(live?.currPos ?? this.pose(root).pos), nearbyLeaves.get(root.ref.id) ?? Infinity);
        if (distance <= radius + Math.min(root.assembly?.boundingRadius ?? 0, 3)) candidates.push({ root, distance });
      }
      candidates.sort((a, b) => a.distance - b.distance || a.root.ref.id - b.root.ref.id);
      this.plans = candidates.slice(0, MAX_ROOTS).map(({ root }) => this.plan(root));
      this.showFootprint(center, radius, false, this.plans.length ? GOLD : BLOCKED);
      this.label = 'Area repair';
      if (!this.plans.length) this.reason = 'No damaged roots in range';
      else {
        const ready = this.plans.filter((plan) => !plan.reason).length;
        this.reason = ready ? `${ready} ready · release Q to rebuild` : this.plans[0].reason ?? 'No clear restore sites';
      }
    } else if (this.terrainMode) {
      const point = this.gesture ? this.lockedTerrain : this.terrainAim();
      this.label = 'Terrain restoration';
      this.reason = point ? this.terrainReason(point, radius) ?? 'Release LMB to restore baseline' : 'Aim at terrain';
      this.count = point ? 1 : 0;
      this.eligible = point && this.reason.startsWith('Release') ? 1 : 0;
      if (point) this.showFootprint(point, radius, true, this.eligible ? GOLD : BLOCKED);
    } else {
      const root = this.gesture
        ? this.lockedId === undefined ? undefined : this.physics.lineage.get(this.lockedId)
        : this.targetRoot();
      if (root) {
        const plan = this.plan(root);
        this.plans = [plan];
        this.label = root.label ?? (root.isFixed ? 'Structural part' : 'Object');
        const hasLeaves = !!plan.descendants.length;
        this.reason = plan.reason ?? (plan.live ? 'Restore material and integrity'
          : hasLeaves ? 'Rebuild from surviving fragments' : 'Rebuild missing matter');
      } else {
        this.reason = 'Aim at a damaged object or fragment';
      }
    }
    if (this.plans.length) {
      this.count = this.plans.length;
      this.eligible = this.plans.filter((plan) => !plan.reason).length;
    }
    this.ghosts.update(this.plans.flatMap((plan) => plan.root.assembly && (!plan.live || !plan.reason)
      ? [{ id: plan.root.ref.id, assembly: plan.root.assembly, pos: plan.pos, quat: plan.quat, blocked: !!plan.reason }] : []));
    if (!this.gesture && this.resultAge > 0) this.reason = this.result;
  }

  private showFootprint(center: THREE.Vector3, radius: number, baseline: boolean, color: number): void {
    const points = this.footprint.geometry.getAttribute('position');
    const height = baseline ? getBaselineTerrainHeight : getTerrainHeight;
    for (let i = 0; i < points.count; i++) {
      const theta = i * Math.PI * 2 / points.count;
      const x = center.x + radius * Math.cos(theta), z = center.z + radius * Math.sin(theta);
      points.setXYZ(i, x, height(x, z) + 0.07, z);
    }
    points.needsUpdate = true;
    this.footprint.material.color.setHex(color);
    this.footprint.visible = true;
  }

  public step(dt = CONFIG.physics.fixedDt): void {
    this.interval = Math.max(0, this.interval - dt);
    if (this.stepManipulation(dt)) return;

    if (this.terrainRequest) {
      const point = this.terrainRequest;
      this.terrainRequest = undefined;
      const radius = this.settings().radius;
      this.physics.refreshSceneQueries();
      const reason = this.terrainReason(point, radius);
      if (reason) {
        this.finish(reason, false);
        return;
      }
      const result = this.arena.restoreTerrainPatch({ x: point.x, z: point.z, radius });
      if (result.ok) this.afterGroundRepair(point, radius);
      this.finish(result.ok ? 'Terrain restored' : result.reason ?? 'Terrain restoration blocked', result.ok);
      return;
    }
    const batch = this.batch;
    if (!batch || this.interval > 0) return;
    if (batch.valley) this.interval = 0.05;
    for (let i = 0; i < this.settings().repairsPerTick && batch.ids.length; i++) {
      const id = batch.ids.shift()!;
      const root = this.physics.lineage.get(id);
      const plan = root ? this.plan(root) : undefined;
      if (plan?.blockingEntity && plan.root.isFixed && plan.root.supportNodeId) {
        const group = this.planLinkedRepair(plan, new Set([...batch.ids, ...batch.waiting]));
        if (group && this.commitLinkedRepair(group, !!batch.valley)) {
          const repairedIds = new Set(group.map(({ root }) => root.ref.id));
          batch.ids = batch.ids.filter((pending) => !repairedIds.has(pending));
          batch.waiting = batch.waiting.filter((pending) => !repairedIds.has(pending));
          batch.repaired += group.length;
          i += group.length - 1;
          continue;
        }
      }
      const failure = !plan ? 'Repair root is unavailable' : plan.reason ?? this.commit(plan, batch.valley);
      if (plan?.movingDebris) batch.movingDebris = true;
      if (!failure) batch.repaired++;
      else if (failure === 'Restore the foundation or supports first' || failure?.startsWith('Restore blocked') || failure === 'Restore position is obstructed') batch.waiting.push(id);
      else batch.failed++;
      batch.reason = failure ?? batch.reason;
    }
    if (!batch.ids.length) {
      const madeProgress = batch.repaired > batch.passStart;
      const retryDebris = !madeProgress && batch.movingDebris && (batch.debrisRetries ?? 0) < 4;
      if (batch.waiting.length && (madeProgress || retryDebris)) {
        batch.ids = batch.waiting;
        batch.waiting = [];
        batch.passStart = batch.repaired;
        batch.movingDebris = false;
        if (retryDebris) {
          batch.debrisRetries = (batch.debrisRetries ?? 0) + 1;
          this.interval = Math.max(this.interval, .2);
        }
      } else {
        batch.failed += batch.waiting.length;
        this.batch = undefined;
        const report = batch.valley ? `World repair · ${batch.repaired} restored · ${batch.failed} blocked` : batch.repaired ? `${batch.repaired} restored${batch.failed ? ` · ${batch.failed} blocked` : ''}`
          : batch.reason ?? 'Nothing to restore';
        this.finish(report, batch.repaired > 0);
      }
    }
  }

  private aimed() {
    const aim = aimAtWorld(this.physics, this.player, this.settings().range);
    const direction = new THREE.Vector3().copy(aim.ray.dir);
    const forward = horizontalMatterAim(direction, this.player.yaw);
    return { ...aim, direction, forward, entity: this.physics.getEntityByCollider(aim.hit?.collider) };
  }

  private intensity(): number {
    const strength = this.settings().intensity / 55;
    const amount = this.mode === 'Disassembly' ? [0.34, 0.62, 1.1][this.techniqueIndex] : 0.72;
    return THREE.MathUtils.clamp(strength * amount, 0.14, 1.6);
  }

  private nearby(center: THREE.Vector3, radius: number, used?: ReadonlySet<number>) {
    const candidates: { entity: SliceableEntity; point: THREE.Vector3; distance: number }[] = [];
    for (const entity of this.physics.entities.values()) {
      if (used?.has(entity.id) || !this.physics.canManipulateMatter(entity) ||
        entity.currPos.distanceTo(center) > radius + entity.assembly.boundingRadius) continue;
      let nearest = radius;
      let point: THREE.Vector3 | undefined;
      for (const collider of entity.colliders) {
        const projected = collider.projectPoint(center, false);
        if (!projected) continue;
        const contact = new THREE.Vector3().copy(projected.point);
        const distance = contact.distanceTo(center);
        if (projected.isInside || distance < nearest) {
          nearest = projected.isInside ? 0 : distance;
          point = contact;
        }
      }
      if (point) candidates.push({ entity, point, distance: nearest });
    }
    return candidates.sort((a, b) => a.distance - b.distance || a.entity.id - b.entity.id);
  }

  private shapeGround(point: THREE.Vector3, forward: THREE.Vector3, form: TerrainForm,
    radius = this.settings().radius, height = this.settings().height): boolean {
    const result = this.arena.editTerrain({
      x: point.x, z: point.z, radius, deltaY: 0,
      profile: terrainForm(form, point, forward, radius, height), safetyCollider: this.player.getCollider(),
    });
    if (result.ok) {
      this.water.refreshObstacles();
      this.trace(point, radius * .68, MATTER_COLORS.Reshaping);
    } else {
      this.result = result.reason ?? 'Terrain edit blocked';
      this.resultAge = 1.2;
    }
    return result.ok;
  }

  private groundShape(point: THREE.Vector3, forward: THREE.Vector3, form: TerrainForm,
    radius = this.settings().radius, height = this.settings().height) {
    const revision = this.arena.getTerrainEditRevision();
    const previous = this.groundPreview;
    if (previous && previous.revision === revision && previous.form === form && previous.radius === radius &&
      previous.height === height && previous.point.distanceToSquared(point) < .0025 &&
      previous.direction.dot(forward) > .999) return previous.shape;
    const shape = formFromTerrain(form, point, forward, radius, height);
    this.groundPreview = { point: point.clone(), direction: forward.clone(), form, radius, height, revision, shape };
    return shape;
  }

  private raiseFormation(point: THREE.Vector3, forward: THREE.Vector3, form: TerrainForm,
    radius?: number, height?: number): boolean {
    const shape = this.groundShape(point, forward, form, radius, height);
    if (!shape || shape.steep || poseBlocked(this.physics, shape.colliders, shape.pos, shape.quat, new Set(), .1)) {
      this.result = 'Formation needs clear, level ground';
      return false;
    }
    let entity: SliceableEntity | null;
    try {
      entity = this.physics.spawnVisualSliceable(shape.assembly, 'concrete', shape.pos, shape.quat,
        undefined, undefined, false, true, undefined, shape.colliders, 'Stone ' + form.toLowerCase());
    } catch {
      entity = null;
    }
    if (!entity) {
      this.result = 'Could not prepare the formation';
      return false;
    }
    this.physics.markEntityOrigin(entity, 'formation', 'stone');
    const edit = this.arena.editTerrain({
      x: point.x, z: point.z, radius: shape.donorRadius, deltaY: 0,
      profile: shape.excavate, extractVolume: shape.assembly.volume, safetyCollider: this.player.getCollider(),
    });
    if (!edit.ok) {
      this.physics.removeSliceable(entity);
      this.physics.lineage.forgetRoots(new Set([entity.id]));
      this.physics.refreshSceneQueries();
      this.result = edit.reason ?? 'Formation could not draw from the ground';
      return false;
    }
    const record = this.physics.lineage.get(entity.id);
    if (record) record.terrainSource = { x: point.x, z: point.z, radius: shape.donorRadius };
    if (form === 'Ramp' || form === 'Platform') this.physics.tagPhaseDeck(entity);
    this.water.refreshObstacles();
    this.trace(shape.pos, shape.assembly.boundingRadius, MATTER_COLORS.Reshaping);
    return true;
  }

  private dissolveGround(point: THREE.Vector3, radius: number, strength: number): boolean {
    const result = this.arena.editTerrain({ x: point.x, z: point.z, radius, deltaY: -Math.min(1.65, strength * .8) });
    if (!result.ok) return false;
    this.water.refreshObstacles();
    this.trace(point, radius * .62, MATTER_COLORS.Disassembly);
    return true;
  }

  private disassemble(target: SliceableEntity, point: THREE.Vector3, direction: THREE.Vector3,
    radius: number, strength: number): boolean {
    const fractured = this.physics.disassembleMatter(target, point, direction, radius, strength);
    this.trace(point, Math.min(radius * .55, target.assembly.boundingRadius), MATTER_COLORS.Disassembly);
    if (fractured && !this.reducedEffects()) this.dust?.(point, Math.min(2, target.assembly.volume * .33), target.kind);
    return fractured;
  }

  private structural(target: SliceableEntity): boolean {
    const change = this.technique === 'Normalize' ? 'normal' :
      this.settings().intensity / 155;
    if (!this.physics.changeStructuralIntegrity(target, change)) return false;
    this.trace(target.currPos, Math.min(3, target.assembly.boundingRadius), MATTER_COLORS.Structure);
    return true;
  }

  private erupt(center: THREE.Vector3, forward: THREE.Vector3, area: boolean): boolean {
    const side = new THREE.Vector3(forward.z, 0, -forward.x);
    const width = Math.max(1.6, this.settings().radius * .42);
    const height = this.settings().height;
    const count = area ? 3 : 1;
    let formed = 0;
    for (let index = 0; index < count; index++) {
      const point = center.clone().addScaledVector(forward, index * (width + .85))
        .addScaledVector(side, index % 2 ? width * .32 : 0);
      point.y = getTerrainHeight(point.x, point.z);
      if (!this.raiseFormation(point, forward, 'Spike', width, height * (1 + index * .16))) continue;
      formed++;
      this.physics.refreshSceneQueries();
      for (const { entity, point: contact } of this.nearby(point, width * 1.3).slice(0, 5)) {
        if (!entity.body.isDynamic()) continue;
        const impulse = forward.clone().multiplyScalar(2.5).setY(6.5).multiplyScalar(entity.body.mass());
        applyBoundedImpulse(entity, impulse, contact, 8, 17);
      }
      this.physics.visitActors(point.clone().setY(point.y + .65), width * 1.35, (actor, outward, falloff) => {
        this.physics.actors?.hit(actor, outward.setY(1.5).multiplyScalar(5 * falloff), 22 * falloff,
          point, { kind: 'impact', faction: 'player', technique: 'matter-eruption' });
      }, { exclude: this.player.getCollider(), occlusion: true });
      if (!this.reducedEffects()) this.dust?.(point, .65, 'concrete');
    }
    this.finish(formed ? `Ground Eruption · ${formed} formed` : this.result || 'No editable mineral source', formed > 0);
    return formed > 0;
  }

  private clearBraces(): void {
    for (const entity of this.braced) entity.matterBraced = undefined;
    this.braced.clear();
  }

  private restorePatch(point: THREE.Vector3, radius: number, remote = false): boolean {
    if (this.terrainReason(point, radius, remote)) return false;
    if (!this.arena.restoreTerrainPatch({ x: point.x, z: point.z, radius }).ok) return false;
    this.afterGroundRepair(point, radius);
    return true;
  }

  private afterGroundRepair(point: THREE.Vector3, radius: number): void {
    this.water.refreshObstacles();
    for (const root of this.physics.lineage.values()) {
      const source = root.terrainSource;
      if (root.origin === 'formation' && source && !source.reclaimed &&
        Math.hypot(source.x - point.x, source.z - point.z) <= radius + source.radius) {
        root.terrainSource = { ...source, reclaimed: true };
        this.physics.topologyVersion++;
      }
    }
  }

  private rootsNear(center: THREE.Vector3, radius: number, limit: number, used?: ReadonlySet<number>): LineageRecord[] {
    const near = new Map<number, number>();
    for (const { entity, distance } of this.nearby(center, radius)) {
      const root = this.physics.lineage.getRootRecord(entity.id);
      if (root) near.set(root.ref.id, Math.min(distance, near.get(root.ref.id) ?? Infinity));
    }
    const candidates: { root: LineageRecord; distance: number }[] = [];
    for (const root of this.physics.lineage.values()) {
      if (!this.eligibleRoot(root) || used?.has(root.ref.id)) continue;
      const live = this.physics.entities.get(root.ref.id);
      if (live && !this.damaged(live)) continue;
      const centerDistance = (live?.currPos ?? this.pose(root).pos).distanceTo(center);
      const distance = Math.min(centerDistance, near.get(root.ref.id) ?? Infinity);
      if (distance <= radius + Math.min(2, root.assembly?.boundingRadius ?? 0)) candidates.push({ root, distance });
    }
    return candidates.sort((a, b) => a.distance - b.distance || a.root.ref.id - b.root.ref.id)
      .slice(0, limit).map(({ root }) => root);
  }

  private pulseRepair(center: THREE.Vector3, radius: number, visited?: Set<number>): void {
    for (const root of this.rootsNear(center, radius, 6, visited)) {
      const plan = this.plan(root);
      if (!plan.reason && !this.commit(plan, true)) {
        visited?.add(root.ref.id);
        break;
      }
    }
    const terrainPoint = center.clone();
    terrainPoint.y = getTerrainHeight(center.x, center.z);
    if (this.restorePatch(terrainPoint, radius, true)) this.trace(terrainPoint, radius * .65, GOLD);
  }

  private startValleyRepair(): void {
    this.cancel();
    const radius = Math.min(8, this.settings().radius + 1);
    const terrain = this.arena.dirtyTerrainCenters(radius);
    const player = this.player.getFeetPosition();
    this.onAreaHeal?.(player, 400);
    terrain.sort((a, b) => Math.hypot(b.x - player.x, b.z - player.z) - Math.hypot(a.x - player.x, a.z - player.z));
    const roots: number[] = [];
    for (const root of this.physics.lineage.values()) {
      const live = this.physics.entities.get(root.ref.id);
      if (this.eligibleRoot(root) && (!live || this.damaged(live))) roots.push(root.ref.id);
    }
    if (!terrain.length && !roots.length) {
      this.finish('The world is already intact', false);
      return;
    }
    this.valleyWork = { terrain, roots, radius, blocked: 0, restored: 0 };
    this.finish('Rebuilding the world · RMB to cancel', true);
  }

  private stepValleyRepair(): boolean {
    const valley = this.valleyWork;
    if (!valley || this.interval > 0) return !!valley;
    const next = valley.terrain.pop();
    if (next) {
      if (this.arena.hasDirtyTerrainAt(next.x, next.z, valley.radius)) {
        const point = new THREE.Vector3(next.x, getTerrainHeight(next.x, next.z), next.z);
        if (this.restorePatch(point, valley.radius, true)) valley.restored++;
        else valley.blocked++;
      }
      this.interval = 0.09;
    } else {
      this.batch = { ids: valley.roots, repaired: valley.restored, failed: valley.blocked, waiting: [],
        passStart: valley.restored, valley: true };
      this.valleyWork = undefined;
    }
    return true;
  }

  private stepWave(dt: number): void {
    const wave = this.wave;
    if (!wave) return;
    wave.distance = Math.min(wave.range, wave.distance + wave.speed * dt);
    if (wave.distance >= wave.next) {
      const center = wave.origin.clone().addScaledVector(wave.forward, wave.next);
      center.y = getTerrainHeight(center.x, center.z) + .6;
      if (wave.technique === 'Restore') this.pulseRepair(center, wave.radius, wave.visited);
      else if (wave.technique === 'Spikes') {
        this.shapeGround(center, wave.forward, 'Spike', wave.radius * .72, this.settings().height);
      } else {
        for (const { entity, point } of this.nearby(center, wave.radius, wave.visited).slice(0, 3)) {
          if (!this.disassemble(entity, point, wave.forward, wave.radius, this.intensity() + .15)) continue;
          wave.visited.add(entity.id);
          for (const child of this.physics.lineage.get(entity.id)?.childrenIds ?? []) wave.visited.add(child);
        }
        this.dissolveGround(center, wave.radius * .65, this.intensity() * .72);
      }
      wave.next += Math.max(1.8, wave.radius * (wave.technique === 'Spikes' ? .85 : .6));
    }
    if (wave.distance >= wave.range) {
      this.wave = undefined;
      this.waveLine.visible = false;
    }
  }

  private stepField(): void {
    const field = this.field;
    if (!field) return;
    if (field.technique === 'Rebuild') {
      this.pulseRepair(field.center, field.radius);
    } else if (field.technique === 'Brace') {
      const next = new Set(this.nearby(field.center, field.radius).slice(0, 24).map(({ entity }) => entity));
      for (const entity of this.braced) if (!next.has(entity)) entity.matterBraced = undefined;
      this.braced.clear();
      for (const entity of next) {
        entity.matterBraced = true;
        this.braced.add(entity);
      }
    } else {
      for (const { entity, point } of this.nearby(field.center, field.radius).slice(0, 2)) {
        const direction = field.center.clone().sub(point);
        if (direction.lengthSq() < .01) direction.set(0, 0, -1);
        this.disassemble(entity, point, direction.normalize(), field.radius, this.intensity() + .25);
      }
    }
  }

  private placeRelocation(point: THREE.Vector3 | null): void {
    if (!this.relocation) {
      const root = this.targetRoot();
      if (!root || root.alive || root.isFixed || !this.eligibleRoot(root)) {
        this.finish('Select a destroyed loose object', false);
        return;
      }
      this.relocation = { id: root.ref.id, generation: root.ref.generation };
      this.finish('Aim at the new location and click to rebuild', true);
      return;
    }
    const root = this.physics.lineage.get(this.relocation.id);
    if (!root || root.alive || root.ref.generation !== this.relocation.generation || root.isFixed) {
      this.relocation = undefined;
      this.finish('The object changed. Select it again', false);
      return;
    }
    if (!point) {
      this.finish('Aim at a solid surface', false);
      return;
    }
    const plan = this.plan(root, point);
    const reason = plan.reason ?? this.commit(plan);
    if (!reason) this.relocation = undefined;
    this.finish(reason ?? 'Object reassembled at the new location', !reason);
  }

  private stepManipulation(dt: number): boolean {
    if (this.stepValleyRepair()) return true;
    if (this.wave) {
      this.stepWave(dt);
      this.action = undefined;
      return true;
    }
    if (this.field && this.interval <= 0 && !this.action) {
      this.stepField();
      this.interval = this.settings().fieldInterval;
      return true;
    }
    if (this.interval > 0 && !(this.field && this.action)) return this.mode !== 'Reconstruction';
    const action = this.action ?? (this.mode === 'Disassembly'
      ? this.areaHeld ? 'area' : this.primaryHeld ? 'target' : undefined : undefined);
    this.action = undefined;
    if (!action) return false;
    this.physics.refreshSceneQueries();
    const aim = this.aimed();
    const range = this.settings().range, radius = this.settings().radius;
    const center = aim.point ?? (action === 'area' ? this.player.getFeetPosition() : null);
    if (this.mode === 'Reconstruction') {
      this.placeRelocation(aim.point);
      return true;
    }
    if (this.mode === 'Wave') {
      const origin = this.player.getFeetPosition().addScaledVector(aim.forward, 1.5);
      this.wave = { origin, forward: aim.forward, distance: 0, next: 0, range,
        radius: Math.max(1.7, radius * .57), speed: this.settings().waveSpeed,
        technique: this.technique, visited: new Set() };
      this.finish(this.technique + ' wave released', true);
      return true;
    }
    if (this.mode === 'Field' && this.field) {
      this.field = undefined;
      this.clearBraces();
      this.finish('Field released', true);
      return true;
    }
    if (!center) {
      this.finish('Aim at physical matter', false);
      return true;
    }
    if (this.mode === 'Field') {
      this.field = { center, radius, technique: this.technique };
      this.interval = 0;
      this.finish(this.technique + ' field active', true);
      return true;
    }
    if (this.mode === 'Reshaping') {
      const form = this.technique as TerrainForm;
      if (aim.entity) {
        const target = aim.entity;
        const shape = this.objectShape(target, form);
        const blocked = !shape || poseBlocked(this.physics, shape.colliders, shape.pos, shape.quat, new Set([target.id]));
        const changed = !!shape && !blocked && !!this.physics.replaceMatterShape(target, shape.assembly, shape.pos, shape.quat, shape.colliders);
        if (changed && shape) this.trace(shape.pos, shape.assembly.boundingRadius, MATTER_COLORS.Reshaping);
        this.finish(changed ? form + ' formed from the object' : shape ? 'Move clear of the proposed shape'
          : 'Aim at a loose object or editable ground', changed);
      } else if (aim.hit && this.physics.isTerrain(aim.hit.collider)) {
        const changed = form === 'Trench' || form === 'Flatten' ? this.shapeGround(center, aim.forward, form) :
          this.raiseFormation(center, aim.forward, form);
        this.finish(changed ? form + ' formed in the terrain' : this.result, changed);
      }
      return true;
    }
    const candidates = action === 'area' ? this.nearby(center, radius).slice(0, 4)
      : aim.entity ? [{ entity: aim.entity, point: center }] : [];
    let completed = 0;
    if (this.mode === 'Structure') {
      if (this.technique === 'Ground Eruption') {
        if (!aim.hit || !this.physics.isTerrain(aim.hit.collider)) this.finish('Aim at editable ground', false);
        else this.erupt(center, aim.forward, action === 'area');
        return true;
      }
      for (const { entity } of candidates) if (this.structural(entity)) completed++;
      this.finish(completed ? `${this.technique} · ${completed} affected` : 'Aim at a tracked object or support', completed > 0);
    } else {
      for (const { entity, point } of candidates) {
        if (this.technique === 'Crack') {
          if (this.structuralCrack(entity, point)) completed++;
        } else {
          const contact = action === 'target' && point.distanceToSquared(this.player.getEyePosition()) < 5.76;
          if (this.disassemble(entity, point, aim.direction, radius, this.intensity() * (contact ? 1.35 : 1))) completed++;
        }
      }
      if (aim.hit && this.physics.isTerrain(aim.hit.collider)) {
        if (this.dissolveGround(center, radius, this.intensity())) completed++;
      }
      if (completed) this.cue(true, this.mode);
      this.interval = action === 'area' ? .29 : .17;
    }
    return true;
  }

  private structuralCrack(entity: SliceableEntity, point: THREE.Vector3): boolean {
    const changed = this.physics.applyEnvironmentalDamage(entity, point, this.intensity(), { allowDetach: true }).damaged;
    if (changed) this.trace(point, Math.min(2, entity.assembly.boundingRadius), MATTER_COLORS.Disassembly);
    return changed;
  }

  private objectShape(entity: SliceableEntity, form: TerrainForm) {
    if (entity.isFixed || entity.isFragment || !this.physics.canManipulateMatter(entity)) return undefined;
    const previous = this.shapePreview;
    const ref = this.physics.getEntityRef(entity);
    const yaw = Math.round(this.player.yaw * 12) / 12;
    if (previous && this.physics.resolveEntityRef(previous.ref) === entity && previous.form === form &&
        previous.yaw === yaw && previous.source.distanceToSquared(entity.currPos) < .0025 &&
        previous.rotation.angleTo(entity.currQuat) < .06) return previous.shape;
    const shape = formObject(entity, form, yaw);
    this.shapePreview = { ref, form, yaw, shape, source: entity.currPos.clone(), rotation: entity.currQuat.clone() };
    return shape;
  }

  private refreshToolPreview(): void {
    const aim = this.aimed();
    const color = MATTER_COLORS[this.mode];
    this.label = this.technique;
    const ice = aim.entity && this.physics.lineage.get(aim.entity.id)?.origin === 'ice';
    this.reason = ice ? 'Ice is tied to its water source' : aim.entity?.label ?? '';
    this.count = this.eligible = 0;
    this.footprint.visible = this.profileLines.visible = false;
    if (this.mode === 'Reconstruction' && this.technique === 'Relocate') {
      const root = this.relocation ? this.physics.lineage.get(this.relocation.id) : this.targetRoot();
      if (root?.assembly && !root.alive && !root.isFixed && this.eligibleRoot(root)) {
        const plan = this.plan(root, this.relocation ? aim.point ?? undefined : undefined);
        this.ghosts.update([{ id: root.ref.id, assembly: root.assembly, pos: plan.pos, quat: plan.quat,
          blocked: !!this.relocation && (!!plan.reason || !aim.point) }]);
        this.label = root.label ?? 'Destroyed object';
        this.reason = this.relocation ? plan.reason ?? 'Click to reassemble here' : 'Click to select this reconstruction record';
      } else {
        this.ghosts.clear();
        this.reason = 'Aim at a destroyed loose object or its fragments';
      }
      return;
    }
    if (this.mode === 'Reshaping' && aim.entity) {
      const shape = this.objectShape(aim.entity, this.technique as TerrainForm);
      if (shape) {
        const blocked = poseBlocked(this.physics, shape.colliders, shape.pos, shape.quat, new Set([aim.entity.id]));
        this.ghosts.update([{ id: aim.entity.id, ...shape, blocked }]);
        this.reason = blocked ? 'Proposed shape is obstructed' : 'Reshape the object in place';
        this.count = 1;
        this.eligible = Number(!blocked);
        return;
      }
    }
    if (this.mode === 'Reshaping' && aim.point && aim.hit && this.physics.isTerrain(aim.hit.collider)) {
      const form = this.technique as TerrainForm;
      const shape = this.groundShape(aim.point, aim.forward, form);
      if (shape) {
        const blocked = shape.steep || poseBlocked(this.physics, shape.colliders, shape.pos, shape.quat, new Set(), .1);
        this.ghosts.update([{ id: -1, ...shape, blocked }]);
        this.showFootprint(aim.point, shape.donorRadius, false, MATTER_COLORS.Reshaping);
        this.count = 1;
        this.eligible = Number(!blocked);
        this.reason = blocked ? 'Formation needs clear, level ground' : 'Raise a solid formation from this ground';
      } else {
        this.ghosts.clear();
        this.drawTerrainProfile(aim.point, aim.forward, form);
        this.reason = 'Preview of the proposed terrain profile';
      }
      return;
    }
    this.ghosts.clear();
    if (this.wave) {
      this.drawWaveFront(this.wave.origin, this.wave.forward, this.wave.distance, this.wave.radius, color);
      this.reason = Math.round(this.wave.distance) + ' m of ' + this.wave.range + ' m';
    } else if (this.mode === 'Wave') {
      this.drawWaveFront(this.player.getFeetPosition(), aim.forward, Math.min(this.settings().range, 7),
        this.settings().radius * .57, color);
      this.reason = 'Wave travels in your direction of aim';
    } else {
      this.waveLine.visible = false;
    }
    const center = this.field?.center ?? aim.point;
    if (center && (this.mode === 'Field' || this.areaHeld ||
        (aim.hit && this.physics.isTerrain(aim.hit.collider) && this.mode === 'Disassembly'))) {
      this.showFootprint(center, this.field?.radius ?? this.settings().radius, false, color);
    }
    if (this.field) this.reason = 'Field active · click or RMB to release';
    if (this.technique === 'Fusion') {
      const first = this.physics.resolveEntityRef(this.fusionSelection);
      const fused = aim.entity && this.physics.lineage.get(aim.entity.id)?.fusionMembers;
      this.reason = first ? `Selected · ${first.label ?? first.kind}` : fused ? 'Click to separate the original components' :
        'Select the first of two touching objects of matching material';
    } else if (this.technique === 'Mend') {
      this.reason = 'Healing uses contact range · Q restores your current body';
    } else if (this.technique === 'Ground Eruption') {
      this.reason = aim.hit && this.physics.isTerrain(aim.hit.collider) ? 'Raise a stone spike · Q sends a line of three' : 'Aim at editable ground';
      if (aim.point && aim.hit && this.physics.isTerrain(aim.hit.collider)) {
        this.showFootprint(aim.point, Math.max(1.6, this.settings().radius * .42), false, color);
      }
    } else if (this.mode === 'Structure' && aim.entity) {
      this.reason = `Integrity ×${(aim.entity.structuralIntegrity ?? 1).toFixed(2)}`;
    }
  }

  private drawWaveFront(origin: THREE.Vector3, forward: THREE.Vector3, distance: number, radius: number, color: number): void {
    const center = origin.clone().addScaledVector(forward, distance);
    const across = new THREE.Vector3(-forward.z, 0, forward.x);
    const attr = this.waveLine.geometry.getAttribute('position');
    for (let i = 0; i < attr.count; i++) {
      const ratio = i / (attr.count - 1) * 2 - 1;
      const point = center.clone().addScaledVector(across, ratio * radius)
        .addScaledVector(forward, (1 - ratio * ratio) * radius * .45);
      attr.setXYZ(i, point.x, getTerrainHeight(point.x, point.z) + .13 + (i % 3) * .055, point.z);
    }
    attr.needsUpdate = true;
    this.waveLine.material.color.setHex(color);
    this.waveLine.visible = true;
  }

  private drawTerrainProfile(center: THREE.Vector3, forward: THREE.Vector3, form: TerrainForm): void {
    const { radius, height } = this.settings();
    const profile = terrainForm(form, center, forward, radius, height);
    const attr = this.profileLines.geometry.getAttribute('position');
    const side = new THREE.Vector3(-forward.z, 0, forward.x);
    let count = 0;
    for (let line = -4; line <= 4; line++) {
      for (let segment = -8; segment < 8; segment++) {
        const ends = [segment, segment + 1].map((i) => {
          const p = center.clone().addScaledVector(forward, radius * i / 9).addScaledVector(side, radius * line / 5);
          const current = getTerrainHeight(p.x, p.z);
          return p.setY(current + profile(p.x, p.z, current) + .08);
        });
        if (ends.some((point) => Math.abs(point.y - getTerrainHeight(point.x, point.z) - .08) > .02)) {
          for (const p of ends) attr.setXYZ(count++, p.x, p.y, p.z);
        }
      }
    }
    attr.needsUpdate = true;
    this.profileLines.geometry.setDrawRange(0, count);
    this.profileLines.visible = count > 0;
  }

  private trace(point: THREE.Vector3, radius: number, color: number): void {
    this.gather([], point, radius);
    this.threads.material.color.setHex(color);
  }

  private commit(plan: RepairPlan, remote = false): string | undefined {
    const { root, live, pos } = plan;
    if (!remote && !this.inRepairRange(plan)) return 'Object is out of range';
    if (live) {
      this.materials.clearStateForRepair(live);
      live.impactDamage = undefined;
      live.structuralIntegrity = undefined;
      this.gather([], pos, root.assembly!.boundingRadius);
      return;
    }
    const restored = this.stageRepair(plan);
    if (!restored) return 'Could not prepare the original geometry';
    this.completeRepair(plan, restored);
    this.physics.refreshSceneQueries();
    return undefined;
  }

  private inRepairRange(plan: RepairPlan): boolean {
    return plan.pos.distanceTo(this.player.getEyePosition()) <= this.settings().range + (plan.root.assembly?.boundingRadius ?? 0);
  }

  private stageRepair({ root, pos, quat }: RepairPlan): SliceableEntity | null {
    // Registration updates the lineage record in place. Keep the root's material tags until commit.
    const tags = root.environmentMaterial;
    try {
      return this.physics.spawnVisualSliceable(root.assembly!, root.kind, pos, quat, undefined, undefined,
        false, root.isFixed, root.supportNodeId, root.colliderDescs, root.label,
        { id: root.ref.id, generation: root.maxGeneration + 1 });
    } catch {
      return null;
    } finally {
      root.environmentMaterial = tags;
    }
  }

  private commitLinkedRepair(plans: RepairPlan[], remote: boolean): boolean {
    if (!remote && plans.some((plan) => !this.inRepairRange(plan))) return false;
    const previous = this.physics.lineage.snapshot();
    const staged: SliceableEntity[] = [];
    for (const plan of plans) {
      const entity = this.stageRepair(plan);
      if (!entity) {
        for (const placed of staged) this.physics.removeSliceable(placed);
        this.physics.lineage.restore(previous);
        this.physics.refreshSceneQueries();
        return false;
      }
      staged.push(entity);
    }
    // All original shapes are available before the first surviving body is consumed.
    plans.forEach((plan, i) => this.completeRepair(plan, staged[i]));
    this.physics.refreshSceneQueries();
    return true;
  }

  private completeRepair({ root, descendants, pos }: RepairPlan, restored: SliceableEntity): void {
    const mostAffected = this.settings().repairMaterials ? undefined : descendants
      .map((id) => this.materials.getState(id))
      .filter((state) => state !== undefined)
      .sort((a, b) => b.char + b.heat + b.moisture + b.charge - (a.char + a.heat + a.moisture + a.charge))[0];
    const material = mostAffected ? {
      entityId: root.ref.id, heat: mostAffected.heat, moisture: mostAffected.moisture, fuel: mostAffected.fuel,
      char: mostAffected.char, charge: mostAffected.charge, burning: mostAffected.burning,
      burnDamageAccum: mostAffected.burnDamageAccum, nextDamageStep: mostAffected.nextDamageStep,
    } : undefined;
    const leaves = descendants.slice(0, 12).map((id) => {
      const piece = this.physics.entities.get(id)!;
      return { id, assembly: piece.assembly, pos: new THREE.Vector3().copy(piece.body.translation()),
        quat: new THREE.Quaternion().copy(piece.body.rotation()) };
    });
    const positions = leaves.map((leaf) => leaf.pos);
    restored.placementId = root.placementId;
    restored.regionId = regionAt(pos.x, pos.z);
    restored.environmentMaterial = root.environmentMaterial ?? restored.environmentMaterial;
    restored.scaleState = root.scaleState;
    for (const id of descendants) {
      const entity = this.physics.entities.get(id);
      if (entity) this.physics.removeSliceable(entity, 'repair');
    }
    this.physics.lineage.markRevived(root.ref.id, restored.generation, 'repair');
    if (material) this.materials.restoreEntitySnapshot({ ...material, entityId: restored.id });
    this.physics.restoreEntityTags(restored);
    const node = this.physics.getSupportNode(root.supportNodeId);
    if (node) node.intact = true;
    this.gather(positions, pos, root.assembly!.boundingRadius);
    if (!this.reducedEffects()) this.returnAnimation = {
      center: pos.clone(),
      leaves: leaves.filter(({ assembly }) => assembly.components.reduce((sum, part) => sum + part.triCount, 0) < 2400).slice(0, 6),
    };
  }

  private gather(positions: THREE.Vector3[], center: THREE.Vector3, radius: number): void {
    if (this.reducedEffects()) return;
    this.threads.material.color.setHex(GOLD);
    const points = this.threads.geometry.getAttribute('position');
    const count = Math.min(24, Math.max(8, positions.length));
    for (let i = 0; i < count; i++) {
      const angle = i * 2.39996;
      const y = i / count - 0.5;
      const start = positions[i] ?? center.clone().add(new THREE.Vector3(Math.cos(angle), y, Math.sin(angle))
        .multiplyScalar(Math.min(4, radius + 0.7)));
      points.setXYZ(i * 2, start.x, start.y, start.z);
      points.setXYZ(i * 2 + 1, center.x, center.y + y * radius, center.z);
    }
    points.needsUpdate = true;
    this.threads.geometry.setDrawRange(0, count * 2);
    this.threadsAge = 0;
  }

  private finish(message: string, success: boolean): void {
    this.resultFailed = !success;
    this.result = this.reason = message;
    this.resultAge = 2.3;
    this.cue(success, this.mode);
  }
}
