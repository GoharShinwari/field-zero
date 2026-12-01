import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { Arena } from './arena';
import { AudioEngine } from './audio';
import { ElementalPoseInput } from './character';
import { CONFIG, DEFAULT_EARTH_SETTINGS, EarthSettings } from './config';
import { EarthEffects } from './earthEffects';
import { EffectsManager } from './effects';
import {
  acquireEntityTarget,
  applyBoundedImpulse,
  applyContinuousAccel,
  getEntityMass,
  sweepRayFirstSolid,
} from './forces';
import { EntityRef } from './lineage';
import { MaterialId } from './materials';
import { assemblyFromConvexPoly, combineVisualAssemblies, createColliderDescsForAssembly } from './meshSlicer';
import { PhysicsRegistry, SliceableEntity } from './physics';
import { PlayerController } from './player';
import { findPoseObstruction } from './restorationGeometry';
import { createBoulderPoly, createBoxPoly, createPrismPoly, createSlopedBoxPoly } from './slicer';
import {
  getTerrainHeight,
  isBuildingFootprintProtected,
  isTerrainUneditableAt,
  waterAt,
} from './terrain';

interface RisingSlab {
  entity: SliceableEntity;
  ref: EntityRef;
  targetY: number;
  startY: number;
  age: number;
  duration: number;
}

export interface EarthHudSnapshot {
  phase: string;
  building: boolean;
  craterMode: boolean;
  holdingBoulder: boolean;
  aimingTerrain: boolean;
  aimingWall: boolean;
  terrainEditEnabled: boolean;
  editRadius: number;
  editHeight: number;
  reticleLabel: string;
  reticleTone: 'ready' | 'locked' | 'blocked';
  reticleSub: string;
  feedback?: { message: string; untilMs: number };
}

const UP = new THREE.Vector3(0, 1, 0);
const BUILD_FORMS = ['Path', 'Ramp', 'Wall'] as const;
const BUILD_FLAGS = RAPIER.QueryFilterFlags.EXCLUDE_SENSORS;
const BUILD_WORLD_LIMIT = 96;

interface BuildTail {
  point: THREE.Vector3;
  forward: THREE.Vector3;
  ref: EntityRef;
  node: string;
  span: number;
  ground: THREE.Vector3;
  rampTop: number;
  pathLevel: number;
  elevated: boolean;
}

interface BuildPiece {
  start: THREE.Vector3;
  end: THREE.Vector3;
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  size: THREE.Vector3;
  rise: number;
  forward: THREE.Vector3;
  anchored: boolean;
  span: number;
  ground: THREE.Vector3;
  rampTop: number;
  pathLevel: number;
  elevated: boolean;
  attach?: { id: number; node: string; seam: boolean };
  pier?: { width: number; height: number };
  donors: { x: number; z: number; radius: number }[];
  error?: string;
}

export class EarthBendingController {
  public power?: import('./combatRules').PowerGate;
  public authorizeConstruction?: (commit: () => boolean, seconds?: number) => boolean;
  public creativeConstruction?: () => boolean;
  private physics: PhysicsRegistry;
  private arena: Arena;
  private player: PlayerController;
  private effects: EffectsManager;
  private audio: AudioEngine;
  private getEarthEffects: () => EarthEffects;

  private settings: EarthSettings = { ...DEFAULT_EARTH_SETTINGS };

  private construction = false;
  private buildForm = 0;
  private drawing = false;
  private buildTail?: BuildTail;
  private buildCount = 0;
  private availableSegments = BUILD_WORLD_LIMIT;
  private nextSample = 0;
  private buildPreview?: BuildPiece;
  private buildHeight?: number;
  private pathOffset = 0;
  private readonly strokeEntities = new Set<number>();

  private craterMode = false;
  private lmbDownMs = -1;
  private lmbHeld = false;
  private heldBoulder: { entity: SliceableEntity; ref: EntityRef; chargeSec: number } | null = null;
  private thrownRocks: { ref: EntityRef; age: number }[] = [];

  private aimingTerrain = false;
  private terrainChargeSec = 0;
  private terrainTarget = new THREE.Vector3();
  private terrainTargetValid = false;
  private terrainRejectReason = '';

  private aimingWall = false;
  private wallSlabsPreview: { pos: THREE.Vector3; quat: THREE.Quaternion; height: number }[] = [];
  private wallValid = false;
  private wallRejectReason = '';
  private risingSlabs: RisingSlab[] = [];
  private wallCounter = 1;
  private rockSeed = 17;

  private lastAction: ElementalPoseInput['action'] = 'idle';
  private actionAge = 10;
  public feedback?: { message: string; untilMs: number };

  private camOrigin = new THREE.Vector3();
  private camDir = new THREE.Vector3();
  private eyePos = new THREE.Vector3();

  constructor(
    physics: PhysicsRegistry,
    arena: Arena,
    player: PlayerController,
    effects: EffectsManager,
    audio: AudioEngine,
    getEarthEffects: () => EarthEffects
  ) {
    this.physics = physics;
    this.arena = arena;
    this.player = player;
    this.effects = effects;
    this.audio = audio;
    this.getEarthEffects = getEarthEffects;
  }

  public configure(settings: EarthSettings): void {
    this.settings = { ...settings };
  }

  public showFeedback(message: string, durationMs = 1000): void {
    this.feedback = { message, untilMs: performance.now() + durationMs };
  }

  public handleEntityRemoved(entityId: number): void {
    if (this.heldBoulder?.entity.id === entityId) {
      this.heldBoulder = null;
    }
    this.risingSlabs = this.risingSlabs.filter((s) => s.entity.id !== entityId);
  }

  public suspend(): void {
    this.lmbHeld = false;
    this.lmbDownMs = -1;
    this.aimingTerrain = false;
    this.terrainChargeSec = 0;
    this.aimingWall = false;
    this.heldBoulder = null;
    this.endStroke();
  }

  public reset(): void {
    this.suspend();
    this.craterMode = false;
    this.construction = false;
    this.buildForm = 0;
    this.buildHeight = undefined;
    this.pathOffset = 0;
    this.thrownRocks.length = 0;
    this.risingSlabs.length = 0;
    this.wallSlabsPreview = [];
    this.lastAction = 'idle';
    this.actionAge = 10;
    this.feedback = undefined;
    this.player.setElementalPose(undefined);
    this.getEarthEffects().clear();
  }

  public onKeyDownQ(_nowMs: number, repeat: boolean, sculpt = false): void {
    if (repeat) return;
    if (!sculpt) {
      this.endStroke();
      this.construction = !this.construction;
      this.aimingTerrain = this.aimingWall = false;
      this.audio.playInterfaceCue(false);
      return;
    }
    this.endStroke();
    this.aimingTerrain = true;
    this.terrainChargeSec = 0;
    this.aimingWall = false;
  }

  public onKeyUpQ(_nowMs: number, playing: boolean): void {
    if (!playing || !this.aimingTerrain) {
      this.aimingTerrain = false;
      this.terrainChargeSec = 0;
      return;
    }
    this.aimingTerrain = false;
    this.commitTerrainShape();
    this.terrainChargeSec = 0;
  }

  public onKeyDownX(repeat: boolean): void {
    if (repeat) return;
    if (this.construction && !this.aimingTerrain) {
      this.endStroke();
      this.buildForm = (this.buildForm + 1) % BUILD_FORMS.length;
      this.audio.playEarthCast('tap');
      return;
    }
    this.craterMode = !this.craterMode;
    this.audio.playEarthCast('tap');
    this.audio.playInterfaceCue(false);
  }

  public onMouseDown(button: number, carryActive: boolean): void {
    if (carryActive) return;
    if (button === 2) {
      if (this.aimingTerrain) {
        this.aimingTerrain = false;
        this.terrainChargeSec = 0;
        return;
      }
      if (this.heldBoulder) {
        this.heldBoulder = null;
        this.lmbHeld = false;
        this.lmbDownMs = -1;
        this.audio.playEarthCast('tap');
        return;
      }
      if (this.construction) {
        this.endStroke();
        const built = [...this.physics.entities.values()].filter((entity) =>
          entity.isFixed && entity.label?.endsWith(' segment') && entity.supportNodeId?.startsWith('earth-construction-')).length;
        this.availableSegments = Math.max(0, BUILD_WORLD_LIMIT - built);
        this.drawing = true;
        return;
      }
      this.aimingWall = true;
    } else if (button === 0) {
      this.lmbHeld = true;
      this.lmbDownMs = performance.now();
    }
  }

  public onMouseUp(button: number, playing: boolean): void {
    if (button === 2) {
      if (this.drawing) {
        this.endStroke();
        return;
      }
      if (playing && this.aimingWall) {
        this.aimingWall = false;
        this.commitEarthWall();
      } else {
        this.aimingWall = false;
      }
      return;
    }
    if (button !== 0) return;
    const heldMs = this.lmbDownMs >= 0 ? performance.now() - this.lmbDownMs : 999;
    this.lmbHeld = false;
    this.lmbDownMs = -1;

    if (!playing) {
      this.heldBoulder = null;
      return;
    }
    if (this.heldBoulder) {
      this.launchHeldBoulder();
    } else if (heldMs < 210) {
      this.castStoneShot();
    }
  }

  private endStroke(): void {
    this.drawing = false;
    this.buildTail = this.buildPreview = undefined;
    this.buildCount = this.nextSample = 0;
    this.strokeEntities.clear();
  }

  public adjustConstructionHeight(change: number): boolean {
    if (!this.construction || this.aimingTerrain) return false;
    if (this.buildForm === 0) this.pathOffset = THREE.MathUtils.clamp(this.pathOffset + change * .25, -1, 6);
    else {
      const previous = this.buildHeight ?? this.settings.editHeight;
      this.buildHeight = THREE.MathUtils.clamp(previous + change * .25, .5, 5);
      if (this.buildForm === 1 && this.buildTail) this.buildTail.rampTop += this.buildHeight - previous;
    }
    return true;
  }

  private builtSupport(collider: RAPIER.Collider | undefined): SliceableEntity | undefined {
    const entity = this.physics.getEntityByCollider(collider);
    if (entity?.isFixed && entity.supportNodeId?.startsWith('earth') &&
      this.physics.getSupportNode(entity.supportNodeId)?.intact) return entity;
    return undefined;
  }

  private pathDeck(point: THREE.Vector3, ceiling: number, excludedId?: number) {
    const hit = this.physics.world.castRayAndGetNormal(
      new RAPIER.Ray({ x: point.x, y: ceiling, z: point.z }, { x: 0, y: -1, z: 0 }),
      ceiling - getTerrainHeight(point.x, point.z) + .2, false, BUILD_FLAGS,
      undefined, this.player.getCollider(), this.player.getBody(), (collider) => {
        const stone = this.builtSupport(collider);
        return !!stone && stone.id !== excludedId && !this.strokeEntities.has(stone.id);
      });
    if (!hit || hit.normal.y <= .42) return;
    const entity = this.builtSupport(hit.collider);
    if (entity) return { y: ceiling - hit.timeOfImpact, entity };
  }

  private sampleBuildPiece(): BuildPiece | undefined {
    const tail = this.buildTail;
    const { constructionWidth, constructionThickness, constructionSegment, sourceRange } = this.settings;
    const form = BUILD_FORMS[this.buildForm];
    const wall = form === 'Wall';
    const path = form === 'Path';
    const free = this.settings.sandboxCreate && (this.creativeConstruction?.() ?? true);
    const ignoreStroke = (collider: RAPIER.Collider) => !this.strokeEntities.has(this.physics.getEntityByCollider(collider)?.id ?? -1);
    const hit = this.physics.world.castRayAndGetNormal(new RAPIER.Ray(this.camOrigin, this.camDir),
      sourceRange + this.eyePos.distanceTo(this.camOrigin), true, BUILD_FLAGS, undefined,
      this.player.getCollider(), this.player.getBody(), ignoreStroke);
    let support = !tail && hit ? this.builtSupport(hit.collider) : undefined;
    const sideJoin = !!support && !!hit && hit.normal.y <= .42;
    let supportUnderfoot: THREE.Vector3 | undefined;
    if (!tail && !support) {
      const feet = this.player.getFeetPosition();
      const contact = this.physics.world.castRayAndGetNormal(
        new RAPIER.Ray(feet.clone().addScaledVector(UP, .18), { x: 0, y: -1, z: 0 }), .42,
        false, BUILD_FLAGS, undefined, this.player.getCollider(), this.player.getBody());
      if (contact && contact.normal.y > .42) {
        support = this.builtSupport(contact.collider);
        if (support) supportUnderfoot = feet.addScaledVector(UP, .18 - contact.timeOfImpact);
      }
    }
    if (!hit && !tail && !free && !support) return undefined;
    const reach = Math.min(sourceRange, Math.max(12, (tail?.point.distanceTo(this.eyePos) ?? 0) + constructionSegment * 2));
    const target = hit ? this.camOrigin.clone().addScaledVector(this.camDir, hit.timeOfImpact) :
      this.eyePos.clone().addScaledVector(this.camDir, reach);
    if (target.distanceTo(this.eyePos) > sourceRange) return undefined;
    const preferred = this.camDir.clone().setY(0);
    if (preferred.lengthSq() < .001) preferred.set(0, 0, -1);
    preferred.normalize();
    const record = support && this.physics.lineage.get(support.id)?.earthStroke;
    const endpoint = record?.end;
    const canExtend = !sideJoin && endpoint && preferred.dot(record.forward) > .15 &&
      (supportUnderfoot || Math.hypot(endpoint.x - target.x, endpoint.z - target.z) < constructionSegment * .92);
    const start = tail?.point.clone() ?? (canExtend ? endpoint.clone() : supportUnderfoot ?
      supportUnderfoot.addScaledVector(preferred, this.player.getCapsuleDimensions().radius + .12) :
      target.clone().addScaledVector(preferred, support && !sideJoin ? 0 : -constructionSegment));
    const forward = (tail ? target.clone().sub(start) : preferred.clone()).setY(0);
    const distance = forward.length();
    if (distance < .001) return undefined;
    forward.divideScalar(distance);
    if (tail && forward.dot(tail.forward) < -.14) return undefined;
    if (tail) forward.lerp(tail.forward, this.settings.constructionSmoothing).normalize();
    const length = tail ? Math.min(distance, constructionSegment) : constructionSegment;
    if (tail && length < constructionSegment * .82) return undefined;
    const end = start.clone().addScaledVector(forward, length);
    const groundY = getTerrainHeight(start.x, start.z);
    const endGround = getTerrainHeight(end.x, end.z);
    const height = this.buildHeight ?? this.settings.editHeight;
    const aimOnGround = !!hit && this.physics.isTerrain(hit.collider);
    const bedding = constructionThickness - .06;
    if (!tail && !canExtend && !sideJoin) start.y = support ? start.y + (wall ? -.02 : constructionThickness - .02) :
      aimOnGround ? groundY + (wall ? -.07 : path ? bedding : .18) : target.y;
    if (path && !tail && !support && aimOnGround) {
      const deck = this.pathDeck(start, start.y + length * .62 + .04);
      if (deck && deck.y + constructionThickness - .02 > start.y) {
        start.y = deck.y + constructionThickness - .02;
        support = deck.entity;
      }
    }
    const elevated = tail?.elevated ?? !!support;
    const rampTop = tail?.rampTop ?? start.y + height;
    const pathLevel = tail?.pathLevel ?? start.y;
    let wanted = form === 'Ramp' ? Math.max(endGround + .17, rampTop) :
      wall ? elevated ? Math.max(start.y, endGround - .07) : endGround - .07 :
      elevated ? Math.max(pathLevel + this.pathOffset, endGround + bedding) :
      aimOnGround && !waterAt(end.x, end.z) ? Math.max(endGround + .085, endGround + bedding + this.pathOffset) : target.y + this.pathOffset;
    if (path && (hit || tail || support)) {
      const midpoint = start.clone().lerp(end, .5);
      const middleGround = getTerrainHeight(midpoint.x, midpoint.z);
      const exclude = canExtend ? support?.id : undefined;
      // Probe only as high as this section can climb, so an overhead deck stays clear.
      const middleDeck = this.pathDeck(midpoint, Math.max(start.y + length * .31, middleGround) + .04, exclude)?.y;
      const endDeck = this.pathDeck(end, Math.max(start.y + length * .62, endGround) + .04, exclude)?.y;
      const groundTop = middleGround + Math.max(.085, bedding + Math.min(0, this.pathOffset));
      if (!waterAt(midpoint.x, midpoint.z)) wanted = Math.max(wanted, 2 * groundTop - start.y);
      if (middleDeck !== undefined) wanted = Math.max(wanted, 2 * (middleDeck + constructionThickness - .02) - start.y);
      if (endDeck !== undefined) wanted = Math.max(wanted, endDeck + constructionThickness - .02);
    }
    end.y = start.y + THREE.MathUtils.clamp(wanted - start.y, -length * .62, length * .62);
    if (free && !hit && !tail && form === 'Path') end.y = start.y;
    const center = start.clone().lerp(end, .5);
    const centerGround = getTerrainHeight(center.x, center.z);
    const anchored = !support && !waterAt(center.x, center.z) && (Math.abs(center.y - centerGround) <= (wall ? .55 : constructionThickness + .19) ||
      !tail && !waterAt(start.x, start.z) && Math.abs(start.y - groundY) < (path ? constructionThickness + .08 : .22));
    const ground = anchored ? new THREE.Vector3(center.x, centerGround, center.z) :
      tail?.ground ?? record?.ground ?? new THREE.Vector3(start.x, groundY, start.z);
    const span = anchored ? 0 : (tail?.span ?? record?.span ?? 0) + length;
    const attach = tail ? { id: tail.ref.id, node: tail.node, seam: true } :
      support ? { id: support.id, node: support.supportNodeId!, seam: !!canExtend } : undefined;
    const size = new THREE.Vector3(wall ? constructionThickness : constructionWidth, wall ? height : constructionThickness,
      length + (attach?.seam ? .10 : .025));
    const pos = center.addScaledVector(UP, size.y * (wall ? .5 : -.5));
    const quat = new THREE.Quaternion().setFromAxisAngle(UP, Math.atan2(-forward.x, -forward.z));
    const piece: BuildPiece = { start, end, pos, quat, size, rise: end.y - start.y, forward, anchored, span, ground,
      rampTop, pathLevel, elevated, attach, donors: [] };
    const playable = CONFIG.world.halfSize - 3;
    if ([start, end].some((point) => Math.abs(point.x) > playable || Math.abs(point.z) > playable ||
      isTerrainUneditableAt(point.x, point.z) ||
      (this.settings.structureProtection && isBuildingFootprintProtected(point.x, point.z, size.x * .5)))) {
      piece.error = 'Ground is protected';
    } else if (!free && !anchored && (!attach || !this.physics.entities.get(attach.id)?.isFixed ||
      !this.physics.getSupportNode(attach.node)?.intact)) {
      piece.error = 'Start on dry ground or connect to a nearby support';
    } else if (!free && span > this.settings.constructionSpan) {
      const pierHeight = pos.y - size.y * .5 - centerGround + .19;
      if (wall || pierHeight < .4 || pierHeight > 9 || isTerrainUneditableAt(pos.x, pos.z) ||
        isBuildingFootprintProtected(pos.x, pos.z, .65)) piece.error = 'This span needs a foundation below it';
      else {
        piece.pier = { width: Math.min(1.05, size.x * .52), height: pierHeight };
        piece.anchored = true;
        piece.span = 0;
      }
    }
    if (!free && !piece.error && !this.settings.terrainEditEnabled) {
      piece.error = 'Construction needs ground editing for its material';
    } else if (!free && !piece.error) {
      const side = new THREE.Vector3().crossVectors(forward, UP);
      const radius = Math.max(2.4, size.x * .52 + 1.65);
      for (const source of [new THREE.Vector3(pos.x, centerGround, pos.z), ground]) {
        for (const sign of [1, -1, 1.65, -1.65]) {
          const donor = source.clone().addScaledVector(side, sign * (size.x * .5 + radius + .55));
          if (!this.validateGroundSource(donor, true) && Math.hypot(donor.x - pos.x, donor.z - pos.z) < 12.5 &&
            !piece.donors.some((other) => Math.hypot(other.x - donor.x, other.z - donor.z) < .5)) {
            piece.donors.push({ x: donor.x, z: donor.z, radius });
          }
        }
      }
      if (!piece.donors.length) piece.error = 'No editable mineral source beside this segment';
    }
    return piece;
  }

  private construct(piece: BuildPiece): boolean {
    const { size, rise, pos, quat, attach } = piece;
    const plate = assemblyFromConvexPoly(createSlopedBoxPoly(size.x, size.y, size.z, rise, MaterialId.COBBLESTONE));
    let assembly = plate;
    const descs = createColliderDescsForAssembly(plate, 'concrete', false);
    if (piece.pier) {
      const { width, height } = piece.pier;
      const offset = new THREE.Vector3(0, -(height + size.y) * .5 + .07, 0);
      const shaft = assemblyFromConvexPoly(createBoxPoly(width, height, width, MaterialId.COBBLESTONE));
      const identity = new THREE.Quaternion();
      assembly = combineVisualAssemblies([{ assembly: plate, offset: new THREE.Vector3(), rotation: identity },
        { assembly: shaft, offset, rotation: identity }]);
      descs.push(...createColliderDescsForAssembly(shaft, 'concrete', false)
        .map((desc) => desc.setTranslation(0, offset.y, 0)));
    }
    const joins = new Map<number, SliceableEntity>();
    const blocked = findPoseObstruction(this.physics, descs, pos, quat, new Set(), .05, (collider) => {
      if (this.physics.isTerrain(collider)) return false;
      const earth = this.builtSupport(collider);
      if (!earth) return true;
      joins.set(earth.id, earth);
      return false;
    });
    if (!descs.length || blocked) {
      const body = this.physics.getEntityByCollider(blocked);
      piece.error = blocked && blocked.handle === this.player.getCollider()?.handle ? 'Step clear of the new stone' :
        body?.label ? `Blocked by ${body.label}` : 'A body or structure blocks the new stone';
      return false;
    }
    const node = `earth-construction-${this.wallCounter++}`;
    const supports = new Set([...joins.values()].map((earth) => earth.supportNodeId!));
    if (attach) supports.add(attach.node);
    this.physics.registerSupportNode(node, piece.anchored || !supports.size,
      piece.anchored ? [] : [...supports].map((id) => [id]));
    const label = 'Earth ' + BUILD_FORMS[this.buildForm].toLowerCase() + ' segment';
    const entity = this.physics.spawnVisualSliceable(assembly, 'concrete', pos, quat, undefined, undefined,
      false, true, node, descs, label);
    if (!entity) {
      this.physics.removeEmptySupportNode(node);
      return false;
    }
    if (piece.donors.length) {
      let error = 'Insufficient earth at the source';
      let source: BuildPiece['donors'][number] | undefined;
      for (const donor of piece.donors) {
        const edit = this.arena.editTerrain({
          ...donor, deltaY: -3.4, extractVolume: assembly.volume, safetyCollider: this.player.getCollider(),
          profile: (x, z) => waterAt(x, z) ? 0 : -3.4 *
            (1 - THREE.MathUtils.smoothstep(Math.hypot(x - donor.x, z - donor.z), donor.radius * .28, donor.radius)),
        });
        if (edit.ok) { source = donor; break; }
        error = edit.reason ?? error;
      }
      if (!source) {
        this.physics.removeSliceable(entity);
        this.physics.lineage.forgetRoots(new Set([entity.id]));
        this.physics.removeEmptySupportNode(node);
        piece.error = error;
        return false;
      }
      this.physics.markEntityOrigin(entity, 'formation', 'stone');
      const record = this.physics.lineage.get(entity.id);
      if (record) record.terrainSource = source;
    } else {
      this.physics.markEntityOrigin(entity, 'sandbox', 'stone');
    }
    if (this.buildForm !== 2) this.physics.tagPhaseDeck(entity);
    const record = this.physics.lineage.get(entity.id);
    if (record) {
      const offset = this.buildForm === 2 ? 0 : size.y;
      const burialDepth = Math.max(.12, ...[piece.start, piece.end].map((point) =>
        getTerrainHeight(point.x, point.z) - point.y + offset)) + .13;
      const seamIds = [...joins.keys()];
      if (attach?.seam && !joins.has(attach.id)) seamIds.push(attach.id);
      record.earthStroke = { end: piece.end.clone(), forward: piece.forward.clone(), span: piece.span,
        ground: piece.ground.clone(), burialDepth, seamIds };
    }
    this.physics.refreshSceneQueries();
    this.strokeEntities.add(entity.id);
    this.buildTail = { point: piece.end, forward: piece.forward, node, ref: this.physics.getEntityRef(entity),
      span: piece.span, ground: piece.ground, rampTop: piece.rampTop, pathLevel: piece.pathLevel, elevated: piece.elevated };
    this.buildCount++;
    const effects = this.getEarthEffects();
    effects.spawnGritBurst(piece.ground, 1.1, 9, this.settings.effectIntensity);
    effects.spawnCrackRing(piece.ground, 1, this.settings.effectIntensity);
    this.risingSlabs.push({ entity, ref: this.buildTail.ref, targetY: pos.y, startY: pos.y - Math.min(1.2, size.y + .35),
      age: 0, duration: .19 });
    if (this.buildCount === 1) this.audio.playEarthCast('wall');
    return true;
  }

  private updateOrigins(): void {
    this.player.getCameraOriginAndDir(this.camOrigin, this.camDir);
    this.player.getEyePosition(this.eyePos);
  }

  private validateGroundSource(point: THREE.Vector3, isTerrainHit: boolean): string | null {
    if (!isTerrainHit && !this.settings.sandboxCreate) {
      return 'Aim at mineral ground or stone';
    }
    if (isTerrainUneditableAt(point.x, point.z)) {
      return 'Uneditable rock face';
    }
    if (this.settings.structureProtection && isBuildingFootprintProtected(point.x, point.z, 0.8)) {
      return 'Building footprint protected';
    }
    if (waterAt(point.x, point.z)) {
      return 'Choose dry mineral ground';
    }
    return null;
  }

  private castStoneShot(): void {
    if (this.power && this.power(.8) === undefined) return;
    this.updateOrigins();
    const targetRes = acquireEntityTarget(this.physics, {
      camOrigin: this.camOrigin,
      camDir: this.camDir,
      eyePos: this.eyePos,
      playerCollider: this.player.getCollider(),
      playerBody: this.player.getBody(),
      maxRange: this.settings.sourceRange,
      assistDeg: 2.5,
      requireDynamic: true,
      checkLos: true,
    });

    if (targetRes.entity && targetRes.eligible && targetRes.entity.environmentMaterial?.earthSource) {
      const ent = targetRes.entity;
      const mass = getEntityMass(ent);
      const aimHit = sweepRayFirstSolid(
        this.physics,
        this.camOrigin,
        this.camDir,
        45,
        this.player.getCollider(),
        this.player.getBody(),
        new Set([ent.id])
      );
      const aimPt = aimHit ? aimHit.point : this.camOrigin.clone().addScaledVector(this.camDir, 35);
      const launchDir = aimPt.sub(ent.currPos).normalize();
      const speed = THREE.MathUtils.clamp(26 / Math.pow(Math.max(1, mass / 6), 0.25), 14, 28);
      ent.body.enableCcd(true);
      applyBoundedImpulse(ent, launchDir.multiplyScalar(mass * speed), undefined, 32, 34);
      this.trackThrownRock(ent);
      this.getEarthEffects().spawnGritBurst(ent.currPos, 0.9, 12, this.settings.effectIntensity);
      this.lastAction = 'shot';
      this.actionAge = 0;
      this.audio.playEarthCast('shot');
      return;
    }

    if (this.physics.getDynamicBodyCount() + 1 > CONFIG.slicer.maxDynamicBodies) {
      this.showFeedback('Too many objects nearby', 900);
      return;
    }

    const hit = sweepRayFirstSolid(
      this.physics,
      this.camOrigin,
      this.camDir,
      this.settings.sourceRange,
      this.player.getCollider(),
      this.player.getBody()
    );
    const groundPos = hit ? hit.point.clone() : this.eyePos.clone().addScaledVector(this.camDir, 5);
    const sourceErr = this.validateGroundSource(groundPos, !!hit?.isTerrain);
    if (sourceErr && !this.settings.sandboxCreate) {
      this.showFeedback(sourceErr, 850);
      return;
    }

    const spawnPos = hit?.isTerrain
      ? groundPos.clone().add(new THREE.Vector3(0, 0.72, 0))
      : this.eyePos.clone().addScaledVector(this.camDir, 2.2).add(new THREE.Vector3(0, -0.25, 0));

    let excavated = false;
    if (hit?.isTerrain && this.settings.terrainEditEnabled) {
      const pit = this.arena.editTerrain({
        x: groundPos.x,
        z: groundPos.z,
        radius: 1.45,
        deltaY: -0.45,
        protectBuildings: this.settings.structureProtection,
      });
      excavated = pit.ok;
      if (!pit.ok && !this.settings.sandboxCreate) {
        this.showFeedback(pit.reason ?? 'Cannot extract earth here', 850);
        return;
      }
    }

    const poly = createBoulderPoly(0.38, MaterialId.COBBLESTONE, this.rockSeed++);
    const aimHit = sweepRayFirstSolid(
      this.physics,
      this.camOrigin,
      this.camDir,
      45,
      this.player.getCollider(),
      this.player.getBody()
    );
    const targetPt = aimHit && aimHit.distance > 3.5 ? aimHit.point : this.camOrigin.clone().addScaledVector(this.camDir, 35);
    const dir = targetPt.sub(spawnPos).normalize();
    const vel = dir.multiplyScalar(25);
    const ang = new THREE.Vector3((Math.random() - 0.5) * 6, (Math.random() - 0.5) * 6, (Math.random() - 0.5) * 6);

    const rock = this.physics.spawnSliceable(
      poly,
      'concrete',
      spawnPos,
      new THREE.Quaternion(),
      vel,
      ang,
      false,
      false,
      undefined,
      'Earth stone'
    );
    if (!rock) return;
    rock.body.enableCcd(true);
    this.physics.markEntityOrigin(rock, 'earth', 'stone');
    const root = this.physics.lineage.get(rock.id);
    if (root && excavated) root.terrainSource = { x: groundPos.x, z: groundPos.z, radius: 1.45 };
    this.trackThrownRock(rock);
    this.getEarthEffects().spawnGritBurst(groundPos, 1.0, 14, this.settings.effectIntensity);
    this.lastAction = 'shot';
    this.actionAge = 0;
    this.audio.playEarthCast('shot');
  }

  private beginBoulderControl(): void {
    if (this.power && this.power(1.3) === undefined) return;
    if (this.heldBoulder) return;
    this.updateOrigins();

    const targetRes = acquireEntityTarget(this.physics, {
      camOrigin: this.camOrigin,
      camDir: this.camDir,
      eyePos: this.eyePos,
      playerCollider: this.player.getCollider(),
      playerBody: this.player.getBody(),
      maxRange: this.settings.sourceRange,
      assistDeg: 3.0,
      requireDynamic: true,
      checkLos: true,
    });

    if (targetRes.entity && targetRes.eligible && targetRes.entity.environmentMaterial?.earthSource && getEntityMass(targetRes.entity) <= 200) {
      targetRes.entity.body.wakeUp();
      this.heldBoulder = {
        entity: targetRes.entity,
        ref: this.physics.getEntityRef(targetRes.entity),
        chargeSec: 0,
      };
      this.audio.playEarthCast('lift');
      return;
    }

    if (this.physics.getDynamicBodyCount() + 1 > CONFIG.slicer.maxDynamicBodies) {
      this.showFeedback('Too many objects nearby', 900);
      this.lmbHeld = false;
      return;
    }

    const hit = sweepRayFirstSolid(
      this.physics,
      this.camOrigin,
      this.camDir,
      this.settings.sourceRange,
      this.player.getCollider(),
      this.player.getBody()
    );
    const feet = this.player.getFeetPosition();
    const fwd = new THREE.Vector3(this.camDir.x, 0, this.camDir.z).normalize();
    const extractPt = hit?.isTerrain ? hit.point.clone() : feet.clone().addScaledVector(fwd, 3.2);
    extractPt.y = getTerrainHeight(extractPt.x, extractPt.z);

    let excavated = false;
    if (this.settings.terrainEditEnabled) {
      const pit = this.arena.editTerrain({
        x: extractPt.x,
        z: extractPt.z,
        radius: 2.1,
        deltaY: -0.68,
        protectBuildings: this.settings.structureProtection,
      });
      excavated = pit.ok;
      if (!pit.ok && !this.settings.sandboxCreate) {
        this.showFeedback(pit.reason ?? 'Cannot extract boulder', 900);
        this.lmbHeld = false;
        return;
      }
    } else if (!this.settings.sandboxCreate) {
      this.showFeedback('Enable terrain edits or aim at stone', 900);
      this.lmbHeld = false;
      return;
    }

    const poly = createBoulderPoly(0.78, MaterialId.COBBLESTONE, this.rockSeed++);
    const spawnPos = extractPt.clone().add(new THREE.Vector3(0, 1.15, 0));
    const boulder = this.physics.spawnSliceable(
      poly,
      'concrete',
      spawnPos,
      new THREE.Quaternion(),
      new THREE.Vector3(0, 2.8, 0),
      new THREE.Vector3(0.4, 0.3, -0.4),
      false,
      false,
      undefined,
      'Earth boulder'
    );
    if (!boulder) {
      this.lmbHeld = false;
      return;
    }
    this.physics.markEntityOrigin(boulder, 'earth', 'stone');
    const root = this.physics.lineage.get(boulder.id);
    if (root && excavated) root.terrainSource = { x: extractPt.x, z: extractPt.z, radius: 2.1 };
    this.heldBoulder = {
      entity: boulder,
      ref: this.physics.getEntityRef(boulder),
      chargeSec: 0,
    };
    this.getEarthEffects().spawnGritBurst(extractPt, 1.8, 24, this.settings.effectIntensity);
    this.getEarthEffects().spawnCrackRing(extractPt, 1.8, this.settings.effectIntensity);
    this.audio.playEarthCast('lift');
  }

  private launchHeldBoulder(): void {
    if (!this.heldBoulder) return;
    const ent = this.physics.resolveEntityRef(this.heldBoulder.ref);
    const charge = THREE.MathUtils.clamp(this.heldBoulder.chargeSec / 0.85, 0, 1);
    this.heldBoulder = null;
    if (!ent || ent.isFixed || !ent.body.isDynamic()) return;

    this.updateOrigins();
    const hit = sweepRayFirstSolid(
      this.physics,
      this.camOrigin,
      this.camDir,
      55,
      this.player.getCollider(),
      this.player.getBody(),
      new Set([ent.id])
    );
    const targetPt = hit ? hit.point : this.camOrigin.clone().addScaledVector(this.camDir, 42);
    const dir = targetPt.sub(ent.currPos).normalize();
    const speed = THREE.MathUtils.lerp(24, 38, charge);
    const mass = getEntityMass(ent);
    const cur = ent.body.linvel();
    const imp = dir.multiplyScalar(speed).sub(new THREE.Vector3(cur.x, cur.y, cur.z)).multiplyScalar(mass);
    ent.body.enableCcd(true);
    applyBoundedImpulse(ent, imp, undefined, 42, 44);
    this.trackThrownRock(ent);
    this.getEarthEffects().spawnGritBurst(ent.currPos, 1.2, 16, this.settings.effectIntensity);
    this.lastAction = 'boulder';
    this.actionAge = 0;
    this.audio.playEarthCast('launch');
  }

  private trackThrownRock(ent: SliceableEntity): void {
    this.thrownRocks.push({ ref: this.physics.getEntityRef(ent), age: 0 });
    if (this.thrownRocks.length > 12) this.thrownRocks.shift();
  }

  private updateTerrainTargetPreview(): void {
    this.updateOrigins();
    const hit = sweepRayFirstSolid(
      this.physics,
      this.camOrigin,
      this.camDir,
      this.settings.sourceRange,
      this.player.getCollider(),
      this.player.getBody()
    );
    if (!hit) {
      const far = this.eyePos.clone().addScaledVector(this.camDir, 12);
      this.terrainTarget.set(far.x, getTerrainHeight(far.x, far.z), far.z);
    } else {
      this.terrainTarget.copy(hit.point);
      this.terrainTarget.y = getTerrainHeight(hit.point.x, hit.point.z);
    }

    this.terrainRejectReason = '';
    if (!this.settings.terrainEditEnabled) {
      this.terrainTargetValid = false;
      this.terrainRejectReason = 'Terrain edits disabled';
      return;
    }
    if (isTerrainUneditableAt(this.terrainTarget.x, this.terrainTarget.z)) {
      this.terrainTargetValid = false;
      this.terrainRejectReason = 'Uneditable rock face';
      return;
    }
    if (this.settings.structureProtection && isBuildingFootprintProtected(this.terrainTarget.x, this.terrainTarget.z, this.settings.editRadius * 0.72)) {
      this.terrainTargetValid = false;
      this.terrainRejectReason = 'Building footprint protected';
      return;
    }
    this.terrainTargetValid = true;
  }

  private commitTerrainShape(): void {
    if (this.power && this.power(1.1) === undefined) return;
    this.updateTerrainTargetPreview();
    if (!this.terrainTargetValid) {
      this.showFeedback(this.terrainRejectReason || 'Aim at clear ground', 950);
      this.audio.playEarthCast('reject');
      return;
    }

    const charge = THREE.MathUtils.clamp(0.45 + this.terrainChargeSec * 0.75, 0.45, 1.0);
    const deltaY = (this.craterMode ? -1 : 1) * this.settings.editHeight * charge;
    const radius = this.settings.editRadius;

    // Narrow raise (<= 2.2m radius) creates a rooted stone pillar if clear; broader raises sculpt terrain ridge
    if (!this.craterMode && radius <= 2.2 && !waterAt(this.terrainTarget.x, this.terrainTarget.z)) {
      const h = Math.abs(deltaY);
      const pillarPos = new THREE.Vector3(
        this.terrainTarget.x,
        getTerrainHeight(this.terrainTarget.x, this.terrainTarget.z) + h * 0.5 - 0.15,
        this.terrainTarget.z
      );
      const pFeet = this.player.getFeetPosition();
      const underPlayer = Math.hypot(pFeet.x - pillarPos.x, pFeet.z - pillarPos.z) < 1.35;
      if (underPlayer) {
        // Check ceiling clearance before lifting player
        const overheadHit = this.physics.world.castRay(
          new RAPIER.Ray(this.player.getCenterPos(), { x: 0, y: 1, z: 0 }),
          h + 1.5,
          true,
          RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
          undefined,
          this.player.getCollider(),
          this.player.getBody()
        );
        if (overheadHit) {
          this.showFeedback('Not enough room overhead', 900);
          this.audio.playEarthCast('reject');
          return;
        }
        this.player.liftSafely(h + 0.1);
      }

      const slabPoly = createPrismPoly(0.95, h, 6, MaterialId.COBBLESTONE);
      const supportId = `earth_pillar_${this.wallCounter++}`;
      this.physics.registerSupportNode(supportId, true);
      const ent = this.physics.spawnSliceable(
        slabPoly,
        'concrete',
        pillarPos,
        new THREE.Quaternion(),
        undefined,
        undefined,
        false,
        true,
        supportId,
        'Earth pillar'
      );
      if (ent) {
        this.physics.markEntityOrigin(ent, 'earth', 'stone');
        this.getEarthEffects().spawnGritBurst(this.terrainTarget, 1.5, 22, this.settings.effectIntensity);
        this.getEarthEffects().spawnCrackRing(this.terrainTarget, 1.6, this.settings.effectIntensity);
        this.effects.triggerCollapseImpulse();
        this.lastAction = 'pillar';
        this.actionAge = 0;
        this.audio.playEarthCast('ridge');
        return;
      }
    }

    let pendingLift = 0;
    const res = this.arena.editTerrain({
      x: this.terrainTarget.x,
      z: this.terrainTarget.z,
      radius,
      deltaY,
      protectBuildings: this.settings.structureProtection,
      validatePreCommit: (deltaAt) => {
        if (deltaY <= 0) return null;
        const pPos = this.player.getCenterPos();
        const lift = deltaAt(pPos.x, pPos.z);
        if (lift > 0.05) {
          const overhead = this.physics.world.castRay(
            new RAPIER.Ray(pPos, { x: 0, y: 1, z: 0 }),
            lift + 1.4,
            true,
            RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
            undefined,
            this.player.getCollider(),
            this.player.getBody()
          );
          if (overhead) return 'Not enough room overhead';
          pendingLift = lift + 0.08;
        }
        return null;
      },
    });

    if (!res.ok) {
      this.showFeedback(res.reason ?? 'Terrain edit blocked', 950);
      this.audio.playEarthCast('reject');
      return;
    }

    if (pendingLift > 0) {
      this.player.liftSafely(pendingLift);
    }

    this.getEarthEffects().spawnGritBurst(this.terrainTarget, radius * 0.85, 28, this.settings.effectIntensity);
    this.getEarthEffects().spawnCrackRing(this.terrainTarget, radius * 0.9, this.settings.effectIntensity);
    this.effects.triggerCollapseImpulse();
    this.lastAction = 'pillar';
    this.actionAge = 0;
    this.audio.playEarthCast(this.craterMode ? 'crater' : 'ridge');
  }

  private updateWallPreview(): void {
    this.updateOrigins();
    const hit = sweepRayFirstSolid(
      this.physics,
      this.camOrigin,
      this.camDir,
      this.settings.sourceRange,
      this.player.getCollider(),
      this.player.getBody()
    );
    const center = hit ? hit.point.clone() : this.eyePos.clone().addScaledVector(this.camDir, 8);
    const fwd = new THREE.Vector3(this.camDir.x, 0, this.camDir.z);
    if (fwd.lengthSq() < 1e-4) fwd.set(0, 0, -1);
    else fwd.normalize();
    const right = new THREE.Vector3().crossVectors(fwd, UP).normalize();
    const baseYaw = Math.atan2(fwd.x, fwd.z);

    this.wallSlabsPreview = [];
    this.wallValid = true;
    this.wallRejectReason = '';

    const slabCount = 4;
    const totalWidth = 5.0;
    const segW = totalWidth / slabCount;
    const wallH = 2.5;
    const probeShape = new RAPIER.Cuboid(segW * 0.45, wallH * 0.45, 0.28);

    for (let i = 0; i < slabCount; i++) {
      const offset = (i - (slabCount - 1) * 0.5) * segW;
      const sx = center.x + right.x * offset;
      const sz = center.z + right.z * offset;
      const sy = getTerrainHeight(sx, sz);
      const h = wallH * (0.94 + ((i + 1) % 2) * 0.1);
      const pos = new THREE.Vector3(sx, sy + h * 0.5 - 0.12, sz);
      const quat = new THREE.Quaternion().setFromAxisAngle(UP, baseYaw + (i % 2 === 0 ? 0.04 : -0.04));

      if (isTerrainUneditableAt(sx, sz)) {
        this.wallValid = false;
        this.wallRejectReason = 'Uneditable rock face';
      } else if (this.settings.structureProtection && isBuildingFootprintProtected(sx, sz, 0.4)) {
        this.wallValid = false;
        this.wallRejectReason = 'Building footprint protected';
      } else if (waterAt(sx, sz)) {
        this.wallValid = false;
        this.wallRejectReason = 'Choose solid ground';
      } else {
        const blocker = this.physics.world.intersectionWithShape(
          pos,
          { x: quat.x, y: quat.y, z: quat.z, w: quat.w },
          probeShape,
          RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
          undefined,
          undefined,
          undefined,
          (col) => !this.physics.isTerrain(col)
        );
        if (blocker) {
          this.wallValid = false;
          this.wallRejectReason = 'Wall space obstructed';
        }
      }
      this.wallSlabsPreview.push({ pos, quat, height: h });
    }
  }

  private commitEarthWall(): void {
    if (this.power && this.power(1.45) === undefined) return;
    this.updateWallPreview();
    if (!this.wallValid) {
      this.showFeedback(this.wallRejectReason || 'Cannot raise wall here', 950);
      this.audio.playEarthCast('reject');
      return;
    }

    const supportId = `earth_wall_${this.wallCounter++}`;
    this.physics.registerSupportNode(supportId, true);
    let spawned = 0;

    for (const s of this.wallSlabsPreview) {
      const poly = createBoxPoly(1.26, s.height, 0.60, MaterialId.COBBLESTONE);
      const ent = this.physics.spawnSliceable(
        poly,
        'concrete',
        s.pos,
        s.quat,
        undefined,
        undefined,
        false,
        true,
        supportId,
        'Earth wall slab'
      );
      if (ent) {
        spawned++;
        this.physics.markEntityOrigin(ent, 'earth', 'stone');
        ent.mesh.position.y = s.pos.y - s.height * 0.7;
        this.risingSlabs.push({
          entity: ent,
          ref: this.physics.getEntityRef(ent),
          targetY: s.pos.y,
          startY: s.pos.y - s.height * 0.7,
          age: 0,
          duration: 0.16,
        });
      }
    }

    if (spawned > 0) {
      const mid = this.wallSlabsPreview[Math.floor(this.wallSlabsPreview.length / 2)].pos;
      this.getEarthEffects().spawnGritBurst(new THREE.Vector3(mid.x, getTerrainHeight(mid.x, mid.z), mid.z), 2.5, 24, this.settings.effectIntensity);
      this.getEarthEffects().spawnCrackRing(new THREE.Vector3(mid.x, getTerrainHeight(mid.x, mid.z), mid.z), 2.6, this.settings.effectIntensity);
      this.effects.triggerCollapseImpulse();
      this.lastAction = 'wall';
      this.actionAge = 0;
      this.audio.playEarthCast('wall');
      } else this.physics.removeEmptySupportNode(supportId);
  }

  public stepFixed(fixedDt: number): void {
    this.updateOrigins();

    if (this.construction && !this.aimingTerrain && !this.heldBoulder && (this.nextSample -= fixedDt) <= 0) {
      const interval = 1 / this.settings.constructionRate;
      this.nextSample = this.drawing ? interval : .09;
      const candidate = this.sampleBuildPiece();
      this.buildPreview = candidate;
      if (this.drawing && this.buildCount >= this.availableSegments) {
        if (candidate) candidate.error = 'Construction limit reached · clear existing pieces';
      } else if (this.drawing && candidate && !candidate.error) {
        const place = () => this.construct(candidate);
        if (this.authorizeConstruction) this.authorizeConstruction(place, this.buildCount ? interval : undefined);
        else place();
      }
    }

    if (this.lmbHeld && !this.heldBoulder && this.lmbDownMs >= 0 && performance.now() - this.lmbDownMs >= 210) {
      this.beginBoulderControl();
    }

    if (this.heldBoulder) {
      const ent = this.physics.resolveEntityRef(this.heldBoulder.ref);
      if (!ent || ent.isFixed || !ent.body.isDynamic()) {
        this.heldBoulder = null;
      } else {
        this.heldBoulder.chargeSec = Math.min(1.0, this.heldBoulder.chargeSec + fixedDt);
        const right = new THREE.Vector3().crossVectors(this.camDir, UP).normalize();
        const target = this.eyePos
          .clone()
          .addScaledVector(this.camDir, 3.3)
          .addScaledVector(right, 0.55);
        const minY = getTerrainHeight(target.x, target.z) + 0.95;
        if (target.y < minY) target.y = minY;

        const lv = ent.body.linvel();
        const posErr = target.sub(ent.currPos);
        const velErr = new THREE.Vector3(-lv.x, -lv.y, -lv.z);
        const accel = posErr.multiplyScalar(75).addScaledVector(velErr, 17);
        accel.y += -CONFIG.physics.gravity.y * ent.body.gravityScale();
        applyContinuousAccel(ent, accel, fixedDt, undefined, 75, 26);
      }
    }

    for (let i = this.thrownRocks.length - 1; i >= 0; i--) {
      this.thrownRocks[i].age += fixedDt;
      if (this.thrownRocks[i].age > 2.2) {
        this.thrownRocks.splice(i, 1);
      } else {
        const ent = this.physics.resolveEntityRef(this.thrownRocks[i].ref);
        if (ent && Math.random() < 0.6) {
          this.getEarthEffects().spawnGritBurst(ent.currPos, 0.35, 2, this.settings.effectIntensity);
        }
      }
    }
  }

  public update(realDt: number): void {
    this.actionAge += realDt;
    if (this.aimingTerrain) {
      this.terrainChargeSec = Math.min(1.0, this.terrainChargeSec + realDt);
      this.updateTerrainTargetPreview();
    }
    if (this.aimingWall) {
      this.updateWallPreview();
    }

    for (let i = this.risingSlabs.length - 1; i >= 0; i--) {
      const r = this.risingSlabs[i];
      r.age += realDt;
      const t = THREE.MathUtils.smoothstep(r.age / r.duration, 0, 1);
      r.entity.mesh.position.y = THREE.MathUtils.lerp(r.startY, r.targetY, t);
      if (r.age >= r.duration) {
        r.entity.mesh.position.y = r.targetY;
        this.risingSlabs.splice(i, 1);
      }
    }

    let action: ElementalPoseInput['action'] = 'idle';
    let holdBlend = 0;
    if (this.heldBoulder) {
      action = 'boulder';
      holdBlend = 1.0;
    } else if (this.aimingTerrain) {
      action = 'pillar';
      holdBlend = 0.85;
    } else if (this.aimingWall || this.drawing) {
      action = 'wall';
      holdBlend = 0.85;
    } else if (this.actionAge < 0.35) {
      action = this.lastAction;
    }

    this.player.setElementalPose({
      ability: 'earth',
      action,
      age: this.actionAge,
      holdBlend,
      twoHanded: action === 'wall' || action === 'boulder' || action === 'pillar',
    });

    const charge = THREE.MathUtils.clamp(0.45 + this.terrainChargeSec * 0.75, 0.45, 1.0);
    this.getEarthEffects().update(realDt, {
      terrainPreview: this.aimingTerrain
        ? {
            pos: this.terrainTarget,
            radius: this.settings.editRadius,
            deltaY: (this.craterMode ? -1 : 1) * this.settings.editHeight * charge,
            valid: this.terrainTargetValid,
          }
        : undefined,
      wallPreview: this.aimingWall ? { slabs: this.wallSlabsPreview, valid: this.wallValid } : undefined,
      constructionPreview: this.construction && !this.aimingTerrain && this.buildPreview ? {
        ...this.buildPreview,
        valid: !this.buildPreview.error,
      } : undefined,
      intensity: this.settings.effectIntensity,
    });
  }

  public getHudSnapshot(): EarthHudSnapshot {
    let reticleLabel = '';
    let reticleTone: EarthHudSnapshot['reticleTone'] = 'ready';
    let reticleSub = '';

    if (this.aimingTerrain) {
      const modeName = this.craterMode ? 'Crater' : this.settings.editRadius <= 2.2 ? 'Pillar' : 'Ridge';
      reticleLabel = this.terrainTargetValid
        ? `${modeName} · ${this.settings.editRadius.toFixed(1)} m`
        : this.terrainRejectReason || 'Blocked';
      reticleTone = this.terrainTargetValid ? 'locked' : 'blocked';
      reticleSub = 'Release Q to Shape · RMB Cancel · X Toggle Mode';
    } else if (this.aimingWall) {
      reticleLabel = this.wallValid ? 'Earth Wall (5 × 2.5 m)' : this.wallRejectReason || 'Blocked';
      reticleTone = this.wallValid ? 'locked' : 'blocked';
      reticleSub = 'Release RMB to Raise Wall';
    } else if (this.heldBoulder) {
      reticleLabel = 'Boulder Ready';
      reticleTone = 'locked';
      reticleSub = 'Release LMB to Launch · RMB Drop';
    } else if (this.construction) {
      const height = this.buildForm === 0 ? this.pathOffset : this.buildHeight ?? this.settings.editHeight;
      reticleLabel = this.buildPreview?.error ?? (this.drawing ? `${this.buildCount} built` : `Draw ${BUILD_FORMS[this.buildForm].toLowerCase()}`);
      reticleTone = this.buildPreview?.error ? 'blocked' : this.buildPreview ? 'locked' : 'ready';
      reticleSub = `Hold RMB · X form · Alt+wheel ${this.buildForm === 0 ? 'lift' : 'height'} (${height.toFixed(1)} m)`;
    }

    return {
      phase: this.heldBoulder
        ? 'Boulder Control'
        : this.aimingWall
          ? 'Earth Wall Aim'
          : this.construction && !this.aimingTerrain ? 'Construction · ' + BUILD_FORMS[this.buildForm]
          : this.craterMode
            ? 'Crater Mode'
            : 'Pillar / Ridge Mode',
      craterMode: this.craterMode,
      building: this.construction && !this.aimingTerrain,
      holdingBoulder: !!this.heldBoulder,
      aimingTerrain: this.aimingTerrain,
      aimingWall: this.aimingWall,
      terrainEditEnabled: this.settings.terrainEditEnabled,
      editRadius: this.settings.editRadius,
      editHeight: this.settings.editHeight,
      reticleLabel,
      reticleTone,
      reticleSub,
      feedback: this.feedback,
    };
  }
}
