import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { CONFIG, PortalsSettings, QualityPreset } from './config';
import { EntityRef } from './lineage';
import { PhysicalCarrySystem } from './physicalCarry';
import { PhysicsRegistry, SliceableEntity } from './physics';
import { PlayerController } from './player';
import { PortalEffects } from './portalEffects';
import {
  buildPortalBasis,
  computeLocalSignedDistance,
  createPortalFrame,
  isInsidePortalEllipse,
  mapDirectionThroughPortal,
  mapPlayerViewAngles,
  mapPointThroughPortal,
  mapQuaternionThroughPortal,
  PortalFrame,
  portalLocalPoint,
} from './portalMath';
import { AudioEngine } from './audio';
import { getTerrainHeight, isInWaterZone } from './terrain';
import { extractBodyLocalShapes } from './swapValidation';

export type PortalPlacementMode = 'free' | 'surface';

export interface PortalHudSnapshot {
  placementMode: PortalPlacementMode;
  surfaceEnabled: boolean;
  portalAOpen: boolean;
  portalBOpen: boolean;
  linked: boolean;
  previewActive: boolean;
  previewSlot: 'A' | 'B' | null;
  previewValid: boolean;
  previewReason: string;
  freeDistance: number;
  apertureWidth: number;
  apertureHeight: number;
  momentumMode: 'fling' | 'stabilize';
  exitBlockedA: boolean;
  exitBlockedB: boolean;
  reticleLabel: string;
  reticleTone: '' | 'ready' | 'warn' | 'blocked';
  reticleSub: string;
}

interface PortalMount {
  mode: PortalPlacementMode;
  hostKind: 'none' | 'terrain' | 'entity' | 'static';
  hostCollider?: RAPIER.Collider;
  hostEntityRef?: EntityRef;
  terrainRevision?: number;
}

interface PortalEndpoint extends PortalMount {
  slot: 'A' | 'B';
  frame: PortalFrame;
  hostColliderHandle?: number;
  sleeveColliders: RAPIER.Collider[];
}

interface CrossingTrack {
  rearmWaitSlot: 'A' | 'B' | null;
  rearmWaitExitSign: 1 | -1;
  crossesThisTick: number;
  lastD_A: number;
  lastD_B: number;
}

type PortalRearm = Pick<CrossingTrack, 'rearmWaitSlot' | 'rearmWaitExitSign'>;

interface HistoricalEndpoint {
  slot: PortalEndpoint['slot'];
  frame: PortalFrame;
  host: { kind: 'none' | 'terrain' } | { kind: 'static'; handle: number } |
    { kind: 'entity'; id: number; generation: number; index: number };
}

interface PortalHistory {
  endpoints: HistoricalEndpoint[];
  player: ReturnType<PortalsController['capturePlayerTransit']>;
  objects: [number, PortalRearm][];
}

const MAX_FLING_SPEED = 52;
const MAX_PLAYER_EXIT_SPEED = 42;
const MAX_CROSSES_PER_TICK = 2;

function computeShapeHalfExtentsInBasis(
  shapes: { shape: RAPIER.Shape; localOffset: THREE.Vector3; localQuat: THREE.Quaternion }[],
  bodyQuat: THREE.Quaternion,
  axisX: THREE.Vector3,
  axisY: THREE.Vector3
): { ex: number; ey: number; ezMax: number } {
  const localX = axisX.clone().applyQuaternion(bodyQuat.clone().invert());
  const localY = axisY.clone().applyQuaternion(bodyQuat.clone().invert());
  let ex = 0.08;
  let ey = 0.08;
  let ezMax = 0.2;

  for (const s of shapes) {
    const q = s.localQuat;
    const invQ = q.clone().invert();
    const sx = localX.clone().applyQuaternion(invQ);
    const sy = localY.clone().applyQuaternion(invQ);
    const offX = Math.abs(s.localOffset.dot(localX));
    const offY = Math.abs(s.localOffset.dot(localY));
    const sh = s.shape;
    let hx = 0.1;
    let hy = 0.1;

    if (sh.type === RAPIER.ShapeType.Ball) {
      const r = (sh as RAPIER.Ball).radius;
      hx = r;
      hy = r;
      ezMax = Math.max(ezMax, r);
    } else if (sh.type === RAPIER.ShapeType.Capsule) {
      const cap = sh as RAPIER.Capsule;
      hx = Math.abs(sx.y) * cap.halfHeight + cap.radius;
      hy = Math.abs(sy.y) * cap.halfHeight + cap.radius;
      ezMax = Math.max(ezMax, cap.halfHeight + cap.radius);
    } else if (sh.type === RAPIER.ShapeType.Cuboid || sh.type === RAPIER.ShapeType.RoundCuboid) {
      const cub = sh as RAPIER.Cuboid;
      const e = cub.halfExtents;
      hx = Math.abs(sx.x) * e.x + Math.abs(sx.y) * e.y + Math.abs(sx.z) * e.z;
      hy = Math.abs(sy.x) * e.x + Math.abs(sy.y) * e.y + Math.abs(sy.z) * e.z;
      ezMax = Math.max(ezMax, Math.max(e.x, e.y, e.z));
    } else if (sh.type === RAPIER.ShapeType.Cylinder || sh.type === RAPIER.ShapeType.RoundCylinder) {
      const cyl = sh as RAPIER.Cylinder;
      hx = Math.abs(sx.y) * cyl.halfHeight + Math.sqrt(Math.max(0, 1 - sx.y * sx.y)) * cyl.radius;
      hy = Math.abs(sy.y) * cyl.halfHeight + Math.sqrt(Math.max(0, 1 - sy.y * sy.y)) * cyl.radius;
      ezMax = Math.max(ezMax, Math.max(cyl.halfHeight, cyl.radius));
    } else if (sh.type === RAPIER.ShapeType.ConvexPolyhedron || sh.type === RAPIER.ShapeType.RoundConvexPolyhedron) {
      const verts = (sh as RAPIER.ConvexPolyhedron).vertices;
      if (verts && verts.length >= 3) {
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        let maxR2 = 0;
        for (let i = 0; i < verts.length; i += 3) {
          const vx = verts[i];
          const vy = verts[i + 1];
          const vz = verts[i + 2];
          const px = sx.x * vx + sx.y * vy + sx.z * vz;
          const py = sy.x * vx + sy.y * vy + sy.z * vz;
          if (px < minX) minX = px;
          if (px > maxX) maxX = px;
          if (py < minY) minY = py;
          if (py > maxY) maxY = py;
          const r2 = vx * vx + vy * vy + vz * vz;
          if (r2 > maxR2) maxR2 = r2;
        }
        hx = Math.max(0.05, (maxX - minX) * 0.5);
        hy = Math.max(0.05, (maxY - minY) * 0.5);
        ezMax = Math.max(ezMax, Math.sqrt(maxR2));
      }
    }

    ex = Math.max(ex, offX + hx);
    ey = Math.max(ey, offY + hy);
  }

  return { ex, ey, ezMax };
}

export class PortalsController {
  public power?: import('./combatRules').PowerGate;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly physics: PhysicsRegistry;
  private readonly player: PlayerController;
  private readonly carry: PhysicalCarrySystem;
  private readonly audio: AudioEngine;
  private readonly effects: PortalEffects;
  private readonly getTerrainRevision: () => number;

  private settings: PortalsSettings;
  private active = false;
  private placementMode: PortalPlacementMode = 'free';
  private portalA: PortalEndpoint | null = null;
  private portalB: PortalEndpoint | null = null;

  private previewSlot: 'A' | 'B' | null = null;
  private previewRollRad = 0;
  private previewFrame: PortalFrame | null = null;
  private previewValid = false;
  private previewReason = '';
  private previewHost: PortalMount | null = null;

  private exitBlockedWarnA = 0;
  private exitBlockedWarnB = 0;
  private feedbackMsg = '';
  private feedbackUntilMs = 0;
  private poseAge = 10;
  private poseAction: 'idle' | 'aim' | 'open' = 'idle';
  private reducedEffects = false;

  private readonly playerTrack: CrossingTrack = {
    rearmWaitSlot: null,
    rearmWaitExitSign: 1,
    crossesThisTick: 0,
    lastD_A: 100,
    lastD_B: 100,
  };
  private readonly entityTracks = new Map<number, CrossingTrack>();
  private readonly prevPlayerCenter = new THREE.Vector3();
  private hasPrevPlayerCenter = false;

  private playerBypassPortal: 'A' | 'B' | null = null;
  private readonly entityBypassPortals = new Map<number, 'A' | 'B'>();
  private readonly physicsHooks: RAPIER.PhysicsHooks;

  private readonly tmpVecA = new THREE.Vector3();

  constructor(
    camera: THREE.PerspectiveCamera,
    physics: PhysicsRegistry,
    player: PlayerController,
    carry: PhysicalCarrySystem,
    audio: AudioEngine,
    effects: PortalEffects,
    initialSettings: PortalsSettings,
    getTerrainRevision: () => number
  ) {
    this.camera = camera;
    this.physics = physics;
    this.player = player;
    this.carry = carry;
    this.audio = audio;
    this.effects = effects;
    this.settings = { ...initialSettings };
    this.getTerrainRevision = getTerrainRevision;

    this.physicsHooks = {
      filterContactPair: (c1, c2, b1, b2) => {
        if (!this.portalA || !this.portalB) return RAPIER.SolverFlags.COMPUTE_IMPULSE;
        const hA = this.portalA.hostColliderHandle;
        const hB = this.portalB.hostColliderHandle;
        if (c1 === hA && this.entityBypassPortals.get(b2) === 'A') return null;
        if (c2 === hA && this.entityBypassPortals.get(b1) === 'A') return null;
        if (c1 === hB && this.entityBypassPortals.get(b2) === 'B') return null;
        if (c2 === hB && this.entityBypassPortals.get(b1) === 'B') return null;
        return RAPIER.SolverFlags.COMPUTE_IMPULSE;
      },
      filterIntersectionPair: () => true,
    };
  }

  public configure(next: PortalsSettings): void {
    this.settings = { ...next };
    if (!this.settings.surfacePlacementEnabled && this.placementMode === 'surface') {
      this.placementMode = 'free';
    }
  }

  public hasOpenPortals(): boolean {
    return !!(this.portalA || this.portalB);
  }

  public hasLinkedPair(): boolean {
    return !!(this.portalA && this.portalB);
  }

  public setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    if (!active) this.suspend();
    this.updatePhysicsHooks();
  }

  private readonly bypassPredicate = (collider: RAPIER.Collider) => this.shouldBypassForPlayer(collider);

  private updatePhysicsHooks(): void {
    const enabled = this.active || this.hasOpenPortals();
    this.physics.setPhysicsHooks(enabled ? this.physicsHooks : undefined);
    this.player.portalHostBypassPredicate = enabled ? this.bypassPredicate : undefined;
    this.carry.portalHostBypassPredicate = enabled ? this.bypassPredicate : undefined;
  }

  public isPreviewing(): boolean {
    return this.previewSlot !== null;
  }

  public getFeedback(): { message: string; untilMs: number } | null {
    return this.feedbackUntilMs > performance.now()
      ? { message: this.feedbackMsg, untilMs: this.feedbackUntilMs }
      : null;
  }

  private showFeedback(msg: string, ms = 900): void {
    this.feedbackMsg = msg;
    this.feedbackUntilMs = performance.now() + ms;
  }

  public suspend(): void {
    this.previewSlot = null;
    this.previewFrame = null;
    this.previewHost = null;
    this.poseAction = 'idle';
  }

  public reset(): void {
    this.suspend();
    this.closeEndpoint('A', false);
    this.closeEndpoint('B', false);
    this.entityTracks.clear();
    this.entityBypassPortals.clear();
    this.playerBypassPortal = null;
    this.playerTrack.rearmWaitSlot = null;
    this.playerTrack.rearmWaitExitSign = 1;
    this.playerTrack.crossesThisTick = 0;
    this.hasPrevPlayerCenter = false;
    this.exitBlockedWarnA = 0;
    this.exitBlockedWarnB = 0;
    this.feedbackUntilMs = 0;
    this.effects.clear();
    this.player.setElementalPose(undefined);
  }

  public capturePlayerTransit() {
    return { rearmSlot: this.playerTrack.rearmWaitSlot, rearmExitSign: this.playerTrack.rearmWaitExitSign,
      lastD_A: this.playerTrack.lastD_A, lastD_B: this.playerTrack.lastD_B };
  }

  public resetPlayerTransit(state?: ReturnType<PortalsController['capturePlayerTransit']>): void {
    this.playerTrack.rearmWaitSlot = this.hasLinkedPair() ? state?.rearmSlot ?? null : null;
    this.playerTrack.rearmWaitExitSign = state?.rearmExitSign ?? 1;
    this.playerTrack.crossesThisTick = 0;
    this.hasPrevPlayerCenter = false;
    this.playerBypassPortal = null;
    this.playerTrack.lastD_A = this.portalA ? this.getPlayerTriggerDistance(this.portalA.frame) : 100;
    this.playerTrack.lastD_B = this.portalB ? this.getPlayerTriggerDistance(this.portalB.frame) : 100;
  }

  public captureHistory(): PortalHistory | undefined {
    if (!this.hasOpenPortals()) return;
    const endpoints: HistoricalEndpoint[] = [];
    for (const endpoint of [this.portalA, this.portalB]) {
      if (!endpoint) continue;
      const { frame, slot, hostKind, hostCollider, hostColliderHandle } = endpoint;
      if (hostKind === 'entity' && hostCollider) {
        const entity = this.physics.resolveEntityRef(endpoint.hostEntityRef);
        const index = entity?.colliders.indexOf(hostCollider) ?? -1;
        if (entity && index >= 0) endpoints.push({ slot, frame, host: { kind: 'entity', id: entity.id,
          generation: entity.generation, index } });
      } else if (hostKind === 'static' && hostColliderHandle !== undefined) {
        endpoints.push({ slot, frame, host: { kind: 'static', handle: hostColliderHandle } });
      } else if (hostKind === 'none' || hostKind === 'terrain') {
        endpoints.push({ slot, frame, host: { kind: hostKind } });
      }
    }
    const objects: PortalHistory['objects'] = [];
    for (const [id, track] of this.entityTracks) {
      if (track.rearmWaitSlot) objects.push([id, { rearmWaitSlot: track.rearmWaitSlot,
        rearmWaitExitSign: track.rearmWaitExitSign }]);
    }
    return { endpoints, player: this.capturePlayerTransit(), objects };
  }

  // Rewind removes current sleeves before replacing their supports and restoring actor poses.
  public prepareHistoryRestore(): void {
    this.reset();
  }

  public restoreHistory(history: PortalHistory | undefined): void {
    if (!history) return;
    for (const { frame, slot, host } of history.endpoints) {
      if (host.kind === 'none') {
        this.openEndpoint(slot, frame, { mode: 'free', hostKind: 'none' });
        continue;
      }
      const entity = host.kind === 'entity' ? this.physics.entities.get(host.id) : undefined;
      const collider = host.kind === 'entity' && entity?.isFixed && entity.generation === host.generation
        ? entity.colliders[host.index] : undefined;
      const normal = frame.normal.clone().negate();
      const ray = new RAPIER.Ray(frame.center.clone().addScaledVector(frame.normal, .13), normal);
      const hit = this.physics.world.castRayAndGetNormal(ray, .28, false, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
        undefined, undefined, undefined, (candidate) => {
          if (host.kind === 'entity') return candidate.handle === collider?.handle;
          if (host.kind === 'static') return candidate.handle === host.handle && (!candidate.parent() || candidate.parent()?.isFixed() === true);
          return this.physics.isTerrain(candidate);
        });
      if (!hit || frame.normal.dot(hit.normal) < .98) continue;
      this.openEndpoint(slot, frame, { mode: 'surface', hostKind: host.kind, hostCollider: hit.collider,
        hostEntityRef: entity ? this.physics.getEntityRef(entity) : undefined,
        terrainRevision: host.kind === 'terrain' ? this.getTerrainRevision() : undefined });
    }
    this.physics.refreshSceneQueries();
    this.resetPlayerTransit(history.player);
    if (!this.hasLinkedPair()) return;
    for (const [id, rearm] of history.objects) {
      if (this.physics.entities.has(id)) this.entityTracks.set(id, { ...rearm, crossesThisTick: 0, lastD_A: 100, lastD_B: 100 });
    }
  }

  public handleEntityRemoved(entityId: number): void {
    this.entityTracks.delete(entityId);
    if (this.portalA?.hostEntityRef?.id === entityId) {
      this.evictStraddlersBeforeClose(this.portalA, this.portalB);
      this.closeEndpoint('A', true);
      this.showFeedback('Portal A closed when its surface broke', 950);
    }
    if (this.portalB?.hostEntityRef?.id === entityId) {
      this.evictStraddlersBeforeClose(this.portalB, this.portalA);
      this.closeEndpoint('B', true);
      this.showFeedback('Portal B closed when its surface broke', 950);
    }
  }

  public togglePlacementMode(): void {
    if (!this.settings.surfacePlacementEnabled) {
      this.placementMode = 'free';
      this.showFeedback('Surface mounting disabled in settings', 900);
      return;
    }
    this.placementMode = this.placementMode === 'free' ? 'surface' : 'free';
    this.audio.playInterfaceCue(false);
  }

  public adjustFreeDistance(stepDir: number): void {
    const next = THREE.MathUtils.clamp(this.settings.freeDistance + stepDir * 1.5, 3, 30);
    this.settings.freeDistance = next;
  }

  public adjustApertureSize(stepDir: number): void {
    const factor = stepDir > 0 ? 1.1 : 1 / 1.1;
    this.settings.apertureWidth = THREE.MathUtils.clamp(this.settings.apertureWidth * factor, 0.8, 2.5);
    this.settings.apertureHeight = THREE.MathUtils.clamp(this.settings.apertureHeight * factor, 0.8, 2.5);

  }

  public rotatePreview(dx: number): void {
    if (!this.previewSlot) return;
    this.previewRollRad += dx * 0.006;
  }

  public onMouseDown(button: number): void {
    if (!this.active) return;
    const slot: 'A' | 'B' | null = button === 0 ? 'A' : button === 2 ? 'B' : null;
    if (!slot) return;
    if (this.previewSlot && this.previewSlot !== slot) {
      // Opposite button cancels current preview cleanly
      this.suspend();

      return;
    }
    this.previewSlot = slot;
    this.previewRollRad = 0;
    this.poseAction = 'aim';
    this.poseAge = 0;
    this.updatePreviewResolution();
  }

  public onMouseUp(button: number, isPlaying: boolean): void {
    if (!this.active || !this.previewSlot) return;
    const slot: 'A' | 'B' | null = button === 0 ? 'A' : button === 2 ? 'B' : null;
    if (slot !== this.previewSlot) return;

    if (!isPlaying) {
      this.suspend();
      return;
    }

    this.updatePreviewResolution();
    if (this.previewValid && this.previewFrame && this.previewHost) {
      this.commitPortal(this.previewSlot, this.previewFrame, this.previewHost);
    } else {
      this.showFeedback(this.previewReason || 'Cannot place a portal here', 750);
      this.audio.playTelekinesisCue('reject');
    }
    this.previewSlot = null;
    this.previewFrame = null;
    this.previewHost = null;
  }

  public cancelPreview(): boolean {
    if (!this.previewSlot) return false;
    this.suspend();

    return true;
  }

  public closePair(): void {
    if (!this.portalA && !this.portalB) return;
    if (this.portalA) this.evictStraddlersBeforeClose(this.portalA, this.portalB);
    if (this.portalB) this.evictStraddlersBeforeClose(this.portalB, this.portalA);
    if (this.portalA) this.effects.notifyClosed('A', this.portalA.frame, this.reducedEffects);
    if (this.portalB) this.effects.notifyClosed('B', this.portalB.frame, this.reducedEffects);
    this.closeEndpoint('A', false);
    this.closeEndpoint('B', false);
    this.entityBypassPortals.clear();
    this.playerBypassPortal = null;
    this.physics.refreshSceneQueries();
    this.audio.playPortalCue('close', 0);
  }

  private commitPortal(
    slot: 'A' | 'B',
    frame: PortalFrame,
    host: PortalMount
  ): void {
    if (this.power && this.power() === undefined) return;
    const existing = slot === 'A' ? this.portalA : this.portalB;
    const other = slot === 'A' ? this.portalB : this.portalA;
    if (existing) {
      this.evictStraddlersBeforeClose(existing, other);
      this.closeEndpoint(slot, false);
    }

    this.openEndpoint(slot, frame, host);
    this.resetPlayerTransit();
    for (const track of this.entityTracks.values()) track.rearmWaitSlot = null;
    this.poseAction = 'open';
    this.poseAge = 0;
    this.effects.notifyOpened(slot, frame, this.reducedEffects);
    this.audio.playPortalCue('open', this.camera.position.distanceTo(frame.center), 0, slot);
    this.physics.refreshSceneQueries();
  }

  private openEndpoint(slot: 'A' | 'B', frame: PortalFrame, host: PortalMount): void {
    const sleeveColliders: RAPIER.Collider[] = [];
    let hostColliderHandle: number | undefined;

    if (host.mode === 'surface' && host.hostCollider && host.hostCollider.isValid()) {
      hostColliderHandle = host.hostCollider.handle;
      this.physics.retainContactFilter(host.hostCollider);
      this.spawnApertureSleeve(frame, sleeveColliders);
    }

    const endpoint: PortalEndpoint = {
      slot,
      frame,
      mode: host.mode,
      hostKind: host.hostKind,
      hostCollider: host.hostCollider,
      hostColliderHandle,
      hostEntityRef: host.hostEntityRef,
      terrainRevision: host.terrainRevision,
      sleeveColliders,
    };

    if (slot === 'A') this.portalA = endpoint;
    else this.portalB = endpoint;
    this.updatePhysicsHooks();
  }

  private spawnApertureSleeve(frame: PortalFrame, out: RAPIER.Collider[]): void {
    // 4 thin static guard boxes framing the aperture behind z=0 (z from -0.04 to -0.88)
    // so bodies inside the host bypass funnel cannot drift sideways into solid wall/terrain.
    const sleeveDepth = 0.44;
    const wallThick = 0.24;
    const zLocal = -0.03 - sleeveDepth;
    const rx = frame.rx;
    const ry = frame.ry;

    const specs = [
      { lx: -(rx + wallThick), ly: 0, hx: wallThick, hy: ry + wallThick * 2 },
      { lx: rx + wallThick, ly: 0, hx: wallThick, hy: ry + wallThick * 2 },
      { lx: 0, ly: ry + wallThick, hx: rx + wallThick * 2, hy: wallThick },
      { lx: 0, ly: -(ry + wallThick), hx: rx + wallThick * 2, hy: wallThick },
    ];

    for (const s of specs) {
      const worldPos = frame.center
        .clone()
        .addScaledVector(frame.right, s.lx)
        .addScaledVector(frame.up, s.ly)
        .addScaledVector(frame.normal, zLocal);
      const desc = RAPIER.ColliderDesc.cuboid(s.hx, s.hy, sleeveDepth)
        .setTranslation(worldPos.x, worldPos.y, worldPos.z)
        .setRotation(frame.quaternion)
        .setFriction(0.5)
        .setRestitution(0.05);
      out.push(this.physics.protectCollider(this.physics.world.createCollider(desc), 'Portal collision sleeve'));
    }
  }

  private closeEndpoint(slot: 'A' | 'B', refreshQueries: boolean): void {
    const ep = slot === 'A' ? this.portalA : this.portalB;
    if (!ep) return;
    if (ep.hostCollider) this.physics.releaseContactFilter(ep.hostCollider);
    for (const col of ep.sleeveColliders) {
      if (col.isValid()) this.physics.world.removeCollider(col, false);
    }
    if (slot === 'A') this.portalA = null;
    else this.portalB = null;
    this.effects.hideEndpoint(slot);
    this.effects.syncStraddlingProxies([]);
    if (this.playerBypassPortal === slot) this.playerBypassPortal = null;
    for (const [bh, ps] of Array.from(this.entityBypassPortals.entries())) {
      if (ps === slot) this.entityBypassPortals.delete(bh);
    }
    if (refreshQueries) this.physics.refreshSceneQueries();
    this.updatePhysicsHooks();
  }

  private evictStraddlersBeforeClose(closing: PortalEndpoint, other: PortalEndpoint | null): void {
    const pCenter = this.player.getCenterPos();
    const dPlayer = computeLocalSignedDistance(pCenter, closing.frame);
    const locP = portalLocalPoint(pCenter, closing.frame);
    const nearClosing =
      closing.mode === 'free'
        ? Math.abs(dPlayer) <= 0.65
        : dPlayer <= 0.42 && dPlayer >= -1.1;
    if (nearClosing && isInsidePortalEllipse(locP.x, locP.y, closing.frame.rx, closing.frame.ry, 0.1, 0.1)) {
      const entrySide: 1 | -1 = dPlayer >= 0 ? 1 : -1;
      if (other && this.tryRelocatePlayerThrough(closing, other, true, entrySide)) {
        return;
      }
      const outSign = closing.mode === 'free' ? entrySide : 1;
      const pushOut = closing.frame.center
        .clone()
        .addScaledVector(closing.frame.right, THREE.MathUtils.clamp(locP.x, -closing.frame.rx * 0.6, closing.frame.rx * 0.6))
        .addScaledVector(closing.frame.up, THREE.MathUtils.clamp(locP.y, -closing.frame.ry * 0.6, closing.frame.ry * 0.6))
        .addScaledVector(closing.frame.normal, outSign * (this.player.getCapsuleDimensions().radius + 0.12));
      if (Math.abs(closing.frame.normal.y) > 0.7) {
        pushOut.y = Math.max(pushOut.y, getTerrainHeight(pushOut.x, pushOut.z) + this.player.getCapsuleDimensions().centerYFromFloor + 0.04);
      }
      this.player.teleportPose(pushOut, {
        supported: false,
        surfaceNormal: closing.frame.normal,
        preserveMomentum: false,
      });
    }

    for (const ent of this.physics.movableEntities) {
      const d = computeLocalSignedDistance(ent.currPos, closing.frame);
      const loc = portalLocalPoint(ent.currPos, closing.frame);
      if (d <= 0.35 && d >= -1.1 && isInsidePortalEllipse(loc.x, loc.y, closing.frame.rx, closing.frame.ry, 0.05, 0.05)) {
        const safeOut = ent.currPos.clone().addScaledVector(closing.frame.normal, ent.assembly.boundingRadius + 0.14 - d);
        ent.currPos.copy(safeOut);
        ent.prevPos.copy(safeOut);
        ent.body.setTranslation(safeOut, true);
        ent.body.wakeUp();
        this.physics.syncEntityInterpolation(ent);
      }
    }
  }

  private updatePreviewResolution(): void {
    if (!this.previewSlot) {
      this.previewFrame = null;
      this.previewValid = false;
      this.previewReason = '';
      this.previewHost = null;
      return;
    }

    const camPos = new THREE.Vector3();
    const camDir = new THREE.Vector3();
    this.player.getCameraOriginAndDir(camPos, camDir);
    const eyePos = this.player.getEyePosition();
    const playerCol = this.player.getCollider();
    const playerBody = this.player.getBody();
    const heldId = this.physics.getHeldEntityId();

    const rx = this.settings.apertureWidth;
    const ry = this.settings.apertureHeight;

    if (this.placementMode === 'free' || !this.settings.surfacePlacementEnabled) {
      const hit = this.physics.world.castRayAndGetNormal(
        new RAPIER.Ray(camPos, camDir),
        this.settings.freeDistance + 1.0,
        true,
        RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
        undefined,
        playerCol,
        playerBody,
        (col) => {
          const ent = this.physics.getEntityByCollider(col);
          return !ent || ent.id !== heldId;
        }
      );

      let dist = THREE.MathUtils.clamp(this.settings.freeDistance, 3, Math.min(30, this.settings.range));
      if (hit && hit.timeOfImpact < dist) {
        dist = Math.max(1.8, hit.timeOfImpact - 0.45);
      }

      const center = camPos.clone().addScaledVector(camDir, dist);
      const ctrlFloor = this.player.hasKey('ControlLeft') || this.player.hasKey('ControlRight');
      let normal: THREE.Vector3;
      if (ctrlFloor || this.player.pitch < -0.96) {
        normal = new THREE.Vector3(0, 1, 0);
      } else if (this.player.pitch > 0.96) {
        normal = new THREE.Vector3(0, -1, 0);
      } else {
        normal = new THREE.Vector3(-camDir.x, 0, -camDir.z);
        if (normal.lengthSq() < 1e-4) normal.set(0, 0, 1);
        normal.normalize();
      }

      const groundY = getTerrainHeight(center.x, center.z);
      if (Math.abs(normal.y) < 0.5 && center.y - ry < groundY + 0.25) {
        center.y = groundY + ry + 0.06;
      } else if (normal.y > 0.5 && center.y < groundY + 0.12) {
        center.y = groundY + 0.12;
      }

      const quat = buildPortalBasis(normal, this.previewRollRad, camDir);
      const frame = createPortalFrame(center, quat, rx, ry);

      let valid = true;
      let reason = '';
      const edge = CONFIG.world.halfSize - 3;
      if (Math.abs(center.x) > edge || Math.abs(center.z) > edge || center.y > CONFIG.flight.altitudeLimit) {
        valid = false;
        reason = 'Outside valley bounds';
      } else if (isInWaterZone(center.x, center.z) && center.y - ry < CONFIG.world.waterLevel) {
        valid = false;
        reason = 'Cannot open underwater';
      } else if (this.overlapsOtherPortal(this.previewSlot, frame)) {
        valid = false;
        reason = 'Overlaps other portal';
      } else if (this.testApertureInsideSolid(frame)) {
        valid = false;
        reason = 'Blocked by solid geometry';
      }

      this.previewFrame = frame;
      this.previewValid = valid;
      this.previewReason = reason;
      this.previewHost = { mode: 'free', hostKind: 'none' };
      return;
    }

    // Surface-mounted placement mode
    const hit = this.physics.world.castRayAndGetNormal(
      new RAPIER.Ray(camPos, camDir),
      this.settings.range + 6,
      true,
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
      undefined,
      playerCol,
      playerBody,
      (col) => {
        const ent = this.physics.getEntityByCollider(col);
        return !ent || ent.id !== heldId;
      }
    );

    if (!hit) {
      this.previewFrame = null;
      this.previewValid = false;
      this.previewReason = 'No surface in range';
      this.previewHost = null;
      return;
    }

    const hitPt = camPos.clone().addScaledVector(camDir, hit.timeOfImpact);
    const hitNormal = new THREE.Vector3(hit.normal.x, hit.normal.y, hit.normal.z).normalize();
    const eyeDist = eyePos.distanceTo(hitPt);
    const quat = buildPortalBasis(hitNormal, this.previewRollRad, camDir);
    const center = hitPt.clone().addScaledVector(hitNormal, 0.03);
    const frame = createPortalFrame(center, quat, rx, ry);

    const hitBody = hit.collider.parent();
    const hitEnt = this.physics.getEntityByCollider(hit.collider);

    let valid = true;
    let reason = '';
    if (eyeDist > this.settings.range) {
      valid = false;
      reason = 'Out of range';
    } else if (hitBody && !hitBody.isFixed()) {
      valid = false;
      reason = 'Requires static surface';
    } else if (hitEnt && !hitEnt.isFixed) {
      valid = false;
      reason = 'Requires fixed surface';
    } else if (isInWaterZone(hitPt.x, hitPt.z) && hitPt.y <= CONFIG.world.waterLevel + 0.08) {
      valid = false;
      reason = 'Cannot mount on water';
    } else if (this.overlapsOtherPortal(this.previewSlot, frame)) {
      valid = false;
      reason = 'Overlaps other portal';
    } else {
      // Check LOS from player eye
      const toHit = hitPt.clone().sub(eyePos);
      const len = toHit.length();
      if (len > 0.25) {
        const los = this.physics.world.castRay(
          new RAPIER.Ray(eyePos, toHit.divideScalar(len)),
          len - 0.12,
          true,
          RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
          undefined,
          playerCol,
          playerBody
        );
        if (los && los.collider.handle !== hit.collider.handle) {
          valid = false;
          reason = 'Line of sight blocked';
        }
      }
    }

    if (valid) {
      // Sample 8 perimeter points + center to ensure flat contiguous host support within 10 deg and 0.08m
      const cosTol = Math.cos((10 * Math.PI) / 180);
      const offsets: [number, number][] = [
        [0, 0],
        [0.82, 0],
        [-0.82, 0],
        [0, 0.82],
        [0, -0.82],
        [0.58, 0.58],
        [-0.58, 0.58],
        [0.58, -0.58],
        [-0.58, -0.58],
      ];
      for (const [ox, oy] of offsets) {
        const samplePt = hitPt
          .clone()
          .addScaledVector(frame.right, ox * rx)
          .addScaledVector(frame.up, oy * ry)
          .addScaledVector(hitNormal, 0.35);
        const sHit = this.physics.world.castRayAndGetNormal(
          new RAPIER.Ray(samplePt, hitNormal.clone().negate()),
          0.55,
          true,
          RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
          undefined,
          playerCol,
          playerBody
        );
        if (!sHit) {
          valid = false;
          reason = 'Surface too small or edge';
          break;
        }
        const sEnt = this.physics.getEntityByCollider(sHit.collider);
        const sampleBody = sHit.collider.parent();
        if ((sampleBody && !sampleBody.isFixed()) || (sEnt && !sEnt.isFixed)) {
          valid = false;
          reason = 'Dynamic surface invalid';
          break;
        }
        if (Math.abs(sHit.timeOfImpact - 0.35) > 0.08) {
          valid = false;
          reason = 'Uneven corner or gap';
          break;
        }
        const sn = new THREE.Vector3(sHit.normal.x, sHit.normal.y, sHit.normal.z).normalize();
        if (sn.dot(hitNormal) < cosTol) {
          valid = false;
          reason = 'Surface angle change';
          break;
        }
      }
    }

    if (valid && this.testExitCorridorBlocked(frame, hit.collider.handle)) {
      valid = false;
      reason = 'Exit side blocked';
    }

    const isTerrain = this.physics.isTerrain(hit.collider);
    this.previewFrame = frame;
    this.previewValid = valid;
    this.previewReason = reason;
    this.previewHost = {
      mode: 'surface',
      hostKind: hitEnt ? 'entity' : isTerrain ? 'terrain' : 'static',
      hostCollider: hit.collider,
      hostEntityRef: hitEnt ? this.physics.getEntityRef(hitEnt) : undefined,
      terrainRevision: isTerrain ? this.getTerrainRevision() : undefined,
    };
  }

  private overlapsOtherPortal(slot: 'A' | 'B', frame: PortalFrame): boolean {
    const other = slot === 'A' ? this.portalB : this.portalA;
    if (!other) return false;
    const dist = frame.center.distanceTo(other.frame.center);
    return dist < Math.max(frame.rx, frame.ry) + Math.max(other.frame.rx, other.frame.ry) * 0.65;
  }

  private testApertureInsideSolid(frame: PortalFrame): boolean {
    const probe = new RAPIER.Cuboid(frame.rx * 0.68, frame.ry * 0.68, 0.08);
    let blocked = false;
    this.physics.world.intersectionsWithShape(
      frame.center,
      frame.quaternion,
      probe,
      (col) => {
        if (col.isSensor()) return true;
        if (col.handle === this.player.getColliderHandle()) return true;
        if (col.parent()?.handle === this.player.getBody().handle) return true;
        blocked = true;
        return false;
      },
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS
    );
    return blocked;
  }

  private resolveExitSide(dst: PortalEndpoint, entrySide: 1 | -1): 1 | -1 {
    // Surface-mounted portals always exit into the open front side (+dst.normal);
    // free-standing portals pass straight through (-dst.normal when entered from behind).
    return dst.mode === 'surface' ? 1 : entrySide;
  }

  private testExitCorridorBlocked(frame: PortalFrame, hostColliderHandle?: number, exitSide: 1 | -1 = 1): boolean {
    const probeCenter = frame.center.clone().addScaledVector(frame.normal, 0.65 * exitSide);
    const probe = new RAPIER.Cuboid(Math.min(0.45, frame.rx * 0.6), Math.min(0.75, frame.ry * 0.6), 0.48);
    let blocked = false;
    this.physics.world.intersectionsWithShape(
      probeCenter,
      frame.quaternion,
      probe,
      (col) => {
        if (col.isSensor()) return true;
        if (col.handle === hostColliderHandle) return true;
        if (col.handle === this.player.getColliderHandle()) return true;
        if (col.parent()?.handle === this.player.getBody().handle) return true;
        blocked = true;
        return false;
      },
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS
    );
    return blocked;
  }

  private shouldBypassForPlayer(col: RAPIER.Collider): boolean {
    if (!this.portalA || !this.portalB || !this.playerBypassPortal) return false;
    const ep = this.playerBypassPortal === 'A' ? this.portalA : this.portalB;
    return ep.hostColliderHandle === col.handle;
  }

  private validateHosts(): void {
    const check = (ep: PortalEndpoint | null, slot: 'A' | 'B') => {
      if (!ep) return;
      if (ep.hostKind === 'terrain' && ep.terrainRevision !== this.getTerrainRevision()) {
        this.evictStraddlersBeforeClose(ep, slot === 'A' ? this.portalB : this.portalA);
        this.closeEndpoint(slot, true);
        this.showFeedback(`Portal ${slot} closed when the ground moved`, 950);
      } else if (ep.hostKind === 'entity') {
        const ent = this.physics.resolveEntityRef(ep.hostEntityRef);
        if (!ent || !ent.isFixed) {
          this.evictStraddlersBeforeClose(ep, slot === 'A' ? this.portalB : this.portalA);
          this.closeEndpoint(slot, true);
          this.showFeedback(`Portal ${slot} closed when its surface changed`, 950);
        }
      }
    };
    check(this.portalA, 'A');
    check(this.portalB, 'B');
  }

  private canPlayerCrossInto(src: PortalEndpoint, dst: PortalEndpoint, entrySide: 1 | -1 = 1): { ok: boolean; reason?: string } {
    const dims = this.player.getCapsuleDimensions();
    const isFloorOrCeiling = Math.abs(src.frame.up.y) < 0.5;
    const ex = dims.radius;
    const ey = isFloorOrCeiling ? dims.radius : dims.halfHeight + dims.radius;
    if (src.frame.rx - ex <= 0.05 || src.frame.ry - ey <= 0.05) {
      return { ok: false, reason: 'Portal too narrow' };
    }

    const held = this.carry.getHeldStateSnapshot();
    if (held) {
      const shapes = extractBodyLocalShapes(held.entity.body);
      const heldExt = computeShapeHalfExtentsInBasis(shapes, held.safeQuat, src.frame.right, src.frame.up);
      if (src.frame.rx - heldExt.ex <= 0.04 || src.frame.ry - heldExt.ey <= 0.04) {
        return { ok: false, reason: 'Held object too large for portal' };
      }
    }

    const exitSide = this.resolveExitSide(dst, entrySide);
    if (this.testExitCorridorBlocked(dst.frame, dst.hostColliderHandle, exitSide)) {
      return { ok: false, reason: 'Exit blocked' };
    }
    return { ok: true };
  }

  public stepBeforePhysics(dt: number): void {
    if (!this.active && !this.hasOpenPortals()) return;
    this.validateHosts();

    this.playerTrack.crossesThisTick = 0;
    this.entityBypassPortals.clear();
    this.playerBypassPortal = null;

    const pCenterNow = this.player.getCenterPos();
    this.prevPlayerCenter.copy(pCenterNow);
    this.hasPrevPlayerCenter = true;

    if (!this.portalA || !this.portalB) {
      this.playerTrack.lastD_A = this.portalA ? this.getPlayerTriggerDistance(this.portalA.frame) : 100;
      this.playerTrack.lastD_B = this.portalB ? this.getPlayerTriggerDistance(this.portalB.frame) : 100;
      return;
    }

    // Determine player host-bypass eligibility before KCC moves player
    const pCenter = pCenterNow;
    const dims = this.player.getCapsuleDimensions();
    const checkPlayerBypass = (src: PortalEndpoint, dst: PortalEndpoint): boolean => {
      if (src.mode !== 'surface' || src.hostColliderHandle === undefined) return false;
      const d = computeLocalSignedDistance(pCenter, src.frame);
      if (d < -0.75 || d > 1.35) return false;
      const loc = portalLocalPoint(pCenter, src.frame);
      const isHoriz = Math.abs(src.frame.up.y) < 0.5;
      const ex = dims.radius;
      const ey = isHoriz ? dims.radius : dims.halfHeight + dims.radius;
      if (!isInsidePortalEllipse(loc.x, loc.y, src.frame.rx, src.frame.ry, ex * 0.85, isHoriz ? ey * 0.85 : ey * 0.45)) {
        return false;
      }
      const entrySide: 1 | -1 = d >= 0 ? 1 : -1;
      const fit = this.canPlayerCrossInto(src, dst, entrySide);
      if (!fit.ok) return false;
      return true;
    };

    if (checkPlayerBypass(this.portalA, this.portalB)) this.playerBypassPortal = 'A';
    else if (checkPlayerBypass(this.portalB, this.portalA)) this.playerBypassPortal = 'B';

    this.playerTrack.lastD_A = this.getPlayerTriggerDistance(this.portalA.frame);
    this.playerTrack.lastD_B = this.getPlayerTriggerDistance(this.portalB.frame);

    const heldId = this.physics.getHeldEntityId();
    const pairs = [[this.portalA, this.portalB], [this.portalB, this.portalA]] as const;
    for (const ent of this.physics.movableEntities) {
      if (!ent.body.isDynamic() || ent.id === heldId) continue;

      let tr = this.entityTracks.get(ent.id);
      if (!tr) {
        tr = { rearmWaitSlot: null, rearmWaitExitSign: 1, crossesThisTick: 0, lastD_A: 100, lastD_B: 100 };
        this.entityTracks.set(ent.id, tr);
      }
      tr.crossesThisTick = 0;

      const pos = ent.currPos;
      const lv = ent.body.linvel();
      const vel = this.tmpVecA.set(lv.x, lv.y, lv.z);
      const speed = vel.length();

      // Clear rearm lock once body moves clear of exit face or leaves aperture
      if (tr.rearmWaitSlot) {
        const waitFrame = tr.rearmWaitSlot === 'A' ? this.portalA.frame : this.portalB.frame;
        const dWait = computeLocalSignedDistance(pos, waitFrame) * tr.rearmWaitExitSign;
        const locWait = portalLocalPoint(pos, waitFrame);
        const insideWait = isInsidePortalEllipse(locWait.x, locWait.y, waitFrame.rx, waitFrame.ry, -0.05, -0.05);
        if (dWait > ent.assembly.boundingRadius + 0.14 || dWait < -ent.assembly.boundingRadius - 0.14 || !insideWait) {
          tr.rearmWaitSlot = null;
        }
      }

      // Check host bypass & fast predicted crossing for dynamic bodies (both directions)
      let shapes: ReturnType<typeof extractBodyLocalShapes> | undefined;

      for (const [src, dst] of pairs) {
        if (ent.body.isSleeping()) break;
        // Distant geometry still records its plane distance in case it moves during the solver step.
        const reach = Math.max(src.frame.rx, src.frame.ry) + ent.assembly.boundingRadius * 2 + .75 + speed * dt;
        if (pos.distanceToSquared(src.frame.center) > reach * reach) continue;
        shapes ??= extractBodyLocalShapes(ent.body);
        const d0 = computeLocalSignedDistance(pos, src.frame);
        const loc = portalLocalPoint(pos, src.frame);
        const ext = computeShapeHalfExtentsInBasis(shapes, ent.currQuat, src.frame.right, src.frame.up);
        const fits = isInsidePortalEllipse(loc.x, loc.y, src.frame.rx, src.frame.ry, ext.ex * 0.88, ext.ey * 0.88);

        if (src.mode === 'surface' && src.hostColliderHandle !== undefined && fits && Math.abs(d0) < ext.ezMax + 0.65) {
          this.entityBypassPortals.set(ent.body.handle, src.slot);
        }

        // Fast pre-step swept crossing to prevent slamming into wall behind surface portal
        if (tr.crossesThisTick < MAX_CROSSES_PER_TICK && tr.rearmWaitSlot !== src.slot && speed > 2.2) {
          const vDotN = vel.dot(src.frame.normal);
          const p1 = pos.clone().addScaledVector(vel, dt);
          const d1 = computeLocalSignedDistance(p1, src.frame);
          const frontCross = d0 > -0.02 && d1 <= 0 && vDotN < -0.05;
          const backCrossAllowed = src.mode === 'free' || this.entityBypassPortals.get(ent.body.handle) === src.slot;
          const backCross = backCrossAllowed && d0 < 0.02 && d1 >= 0 && vDotN > 0.05;

          if (frontCross || backCross) {
            const entrySide: 1 | -1 = frontCross ? 1 : -1;
            const t = THREE.MathUtils.clamp(Math.abs(d0) / Math.max(1e-5, Math.abs(d0 - d1)), 0, 1);
            const hitWorld = pos.clone().lerp(p1, t);
            const hitLoc = portalLocalPoint(hitWorld, src.frame);
            if (isInsidePortalEllipse(hitLoc.x, hitLoc.y, src.frame.rx, src.frame.ry, ext.ex * 0.88, ext.ey * 0.88)) {
              const preRay = this.physics.world.castRay(
                new RAPIER.Ray(pos, vel.clone().normalize()),
                Math.max(0, pos.distanceTo(hitWorld) - 0.05),
                true,
                RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
                undefined,
                undefined,
                ent.body,
                (col) => col.handle !== src.hostColliderHandle
              );
              if (!preRay && this.tryRelocateEntityThrough(ent, shapes, hitWorld, src, dst, (1 - t) * dt, entrySide)) {
                if (dst.hostColliderHandle !== undefined) this.entityBypassPortals.set(ent.body.handle, dst.slot);
                tr.crossesThisTick++;
                tr.rearmWaitSlot = dst.slot;
                tr.rearmWaitExitSign = this.resolveExitSide(dst, entrySide);
                break;
              }
            }
          }
        }
      }

      tr.lastD_A = computeLocalSignedDistance(ent.currPos, this.portalA.frame);
      tr.lastD_B = computeLocalSignedDistance(ent.currPos, this.portalB.frame);
    }
  }

  public stepAfterPhysics(dt: number): void {
    if ((!this.active && !this.hasOpenPortals()) || !this.portalA || !this.portalB) return;

    // 1. Check Player crossing (front-to-back and back-to-front)
    if (this.playerTrack.rearmWaitSlot) {
      const waitFrame = this.playerTrack.rearmWaitSlot === 'A' ? this.portalA.frame : this.portalB.frame;
      const dWait = this.getPlayerTriggerDistance(waitFrame) * this.playerTrack.rearmWaitExitSign;
      const pCenter = this.player.getCenterPos();
      const locWait = portalLocalPoint(pCenter, waitFrame);
      const insideWait = isInsidePortalEllipse(locWait.x, locWait.y, waitFrame.rx, waitFrame.ry, -0.05, -0.05);
      if (dWait > this.player.getCapsuleDimensions().radius + 0.16 || dWait < -0.5 || !insideWait) {
        this.playerTrack.rearmWaitSlot = null;
      }
    }

    const pairs: [PortalEndpoint, PortalEndpoint][] = [
      [this.portalA, this.portalB],
      [this.portalB, this.portalA],
    ];

    for (const [src, dst] of pairs) {
      if (this.playerTrack.rearmWaitSlot === src.slot) continue;
      const d0 = src.slot === 'A' ? this.playerTrack.lastD_A : this.playerTrack.lastD_B;
      const d1 = this.getPlayerTriggerDistance(src.frame);
      const pVel = this.player.getVelocity();
      const movingInFront = pVel.dot(src.frame.normal) < -0.02 || d1 - d0 < -0.002;
      const movingInBack = pVel.dot(src.frame.normal) > 0.02 || d1 - d0 > 0.002;
      const frontCross = d0 > -0.04 && d1 <= 0 && movingInFront;
      const backCrossAllowed = src.mode === 'free' || this.playerBypassPortal === src.slot;
      const backCross = backCrossAllowed && d0 < 0.04 && d1 >= 0 && movingInBack;

      if (frontCross || backCross) {
        const entrySide: 1 | -1 = frontCross ? 1 : -1;
        const pCenter = this.player.getCenterPos();
        const t = THREE.MathUtils.clamp(Math.abs(d0) / Math.max(1e-5, Math.abs(d0 - d1)), 0, 1);
        const sampleCenter = this.hasPrevPlayerCenter
          ? this.prevPlayerCenter.clone().lerp(pCenter, t)
          : pCenter;
        const loc = portalLocalPoint(sampleCenter, src.frame);
        const dims = this.player.getCapsuleDimensions();
        const isHoriz = Math.abs(src.frame.up.y) < 0.5;
        const ex = dims.radius;
        const ey = isHoriz ? dims.radius : dims.halfHeight + dims.radius;

        if (isInsidePortalEllipse(loc.x, loc.y, src.frame.rx, src.frame.ry, ex * 0.85, isHoriz ? ey * 0.85 : ey * 0.45)) {
          if (this.tryRelocatePlayerThrough(src, dst, false, entrySide)) {
            this.playerTrack.rearmWaitSlot = dst.slot;
            this.playerTrack.rearmWaitExitSign = this.resolveExitSide(dst, entrySide);
            break;
          }
        }
      }
    }

    // 2. Check Post-step dynamic entity crossings (both directions)
    const heldId = this.physics.getHeldEntityId();
    for (const ent of this.physics.movableEntities) {
      if (!ent.body.isDynamic() || ent.id === heldId) continue;
      const tr = this.entityTracks.get(ent.id);
      if (!tr || tr.crossesThisTick >= MAX_CROSSES_PER_TICK) continue;

      let shapes: ReturnType<typeof extractBodyLocalShapes> | undefined;
      for (const [src, dst] of pairs) {
        if (tr.rearmWaitSlot === src.slot) continue;
        const d0 = src.slot === 'A' ? tr.lastD_A : tr.lastD_B;
        const d1 = computeLocalSignedDistance(ent.currPos, src.frame);
        const lv = ent.body.linvel();
        const vel = this.tmpVecA.set(lv.x, lv.y, lv.z);
        const frontCross = d0 > -0.02 && d1 <= 0 && (vel.dot(src.frame.normal) < -0.02 || d1 - d0 < -0.002);
        const backCrossAllowed = src.mode === 'free' || this.entityBypassPortals.get(ent.body.handle) === src.slot;
        const backCross = backCrossAllowed && d0 < 0.02 && d1 >= 0 && (vel.dot(src.frame.normal) > 0.02 || d1 - d0 > 0.002);
        if (frontCross || backCross) {
          const entrySide: 1 | -1 = frontCross ? 1 : -1;
          const hitLoc = portalLocalPoint(ent.currPos, src.frame);
          if (!isInsidePortalEllipse(hitLoc.x, hitLoc.y, src.frame.rx, src.frame.ry)) continue;
          shapes ??= extractBodyLocalShapes(ent.body);
          const ext = computeShapeHalfExtentsInBasis(shapes, ent.currQuat, src.frame.right, src.frame.up);
          if (isInsidePortalEllipse(hitLoc.x, hitLoc.y, src.frame.rx, src.frame.ry, ext.ex * 0.88, ext.ey * 0.88)) {
            if (this.tryRelocateEntityThrough(ent, shapes, ent.currPos, src, dst, dt * 0.25, entrySide)) {
              tr.crossesThisTick++;
              tr.rearmWaitSlot = dst.slot;
              tr.rearmWaitExitSign = this.resolveExitSide(dst, entrySide);
              break;
            }
          }
        }
      }
    }
  }

  private getPlayerTriggerDistance(frame: PortalFrame): number {
    const dCenter = computeLocalSignedDistance(this.player.getCenterPos(), frame);
    // Horizontal portals: trigger via eye when approaching from below so camera doesn't clip ceiling/back
    if (frame.normal.y < -0.5 && dCenter >= -0.1) {
      return computeLocalSignedDistance(this.player.getEyePosition(), frame);
    }
    if (frame.normal.y > 0.5 && dCenter <= 0.1) {
      return computeLocalSignedDistance(this.player.getEyePosition(), frame);
    }
    return dCenter;
  }

  private tryRelocatePlayerThrough(
    src: PortalEndpoint,
    dst: PortalEndpoint,
    silent: boolean,
    entrySide: 1 | -1 = 1
  ): boolean {
    const exitSide = this.resolveExitSide(dst, entrySide);
    const flipY = entrySide === exitSide;
    const exitNormal = dst.frame.normal.clone().multiplyScalar(exitSide);
    const entryNormal = src.frame.normal.clone().multiplyScalar(entrySide);

    const fit = this.canPlayerCrossInto(src, dst, entrySide);
    if (!fit.ok) {
      if (!silent) {
        if (src.slot === 'A') this.exitBlockedWarnA = 0.6;
        else this.exitBlockedWarnB = 0.6;
        this.showFeedback(fit.reason ?? 'Blocked', 750);
      }
      // Push back safely onto the entering side of src so player doesn't walk into wall
      const pCenter = this.player.getCenterPos();
      const loc = portalLocalPoint(pCenter, src.frame);
      const pushOut = src.frame.center
        .clone()
        .addScaledVector(src.frame.right, loc.x)
        .addScaledVector(src.frame.up, loc.y)
        .addScaledVector(entryNormal, 0.08);
      this.player.teleportPose(pushOut, { supported: false, surfaceNormal: entryNormal, preserveMomentum: false });
      return false;
    }

    const pCenter = this.player.getCenterPos();
    const mappedCenter = mapPointThroughPortal(pCenter, src.frame, dst.frame, new THREE.Vector3(), flipY);
    const dims = this.player.getCapsuleDimensions();

    // Ensure upright capsule stays cleanly on the exit side (exitSide * dst.normal)
    const minExtentAlongNormal =
      Math.abs(dst.frame.normal.y) * dims.halfHeight + dims.radius;
    const dExitSigned = computeLocalSignedDistance(mappedCenter, dst.frame) * exitSide;
    const requiredMinD = dst.mode === 'surface' && Math.abs(dst.frame.normal.y) < 0.5
      ? 0.06
      : minExtentAlongNormal + 0.05;
    let normalPush = 0;
    if (dExitSigned < requiredMinD) {
      normalPush = requiredMinD - dExitSigned;
      mappedCenter.addScaledVector(exitNormal, normalPush);
    }

    // Clamp inside valley bounds
    const edge = CONFIG.world.halfSize - 3;
    mappedCenter.x = THREE.MathUtils.clamp(mappedCenter.x, -edge, edge);
    mappedCenter.z = THREE.MathUtils.clamp(mappedCenter.z, -edge, edge);

    // Validate upright player capsule clearance at exit
    const capShape = new RAPIER.Capsule(Math.max(0.08, dims.halfHeight - 0.02), Math.max(0.08, dims.radius - 0.01));
    const held = this.carry.getHeldStateSnapshot();
    const heldBodyHandle = held?.entity.body.handle;

    let blocked = false;
    this.physics.world.intersectionsWithShape(
      mappedCenter,
      { x: 0, y: 0, z: 0, w: 1 },
      capShape,
      (col) => {
        if (col.isSensor()) return true;
        if (col.handle === this.player.getColliderHandle()) return true;
        const parent = col.parent();
        if (parent && (parent.handle === this.player.getBody().handle || parent.handle === heldBodyHandle)) return true;
        if (dst.mode === 'surface' && col.handle === dst.hostColliderHandle) return true;
        blocked = true;
        return false;
      },
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS
    );
    if (blocked) {
      if (!silent) {
        if (src.slot === 'A') this.exitBlockedWarnA = 0.6;
        else this.exitBlockedWarnB = 0.6;
        this.showFeedback('Exit obstructed', 750);
      }
      return false;
    }

    // Atomic carry object validation & mapping
    let destHeldPos: THREE.Vector3 | null = null;
    let destHeldQuat: THREE.Quaternion | null = null;
    if (held) {
      destHeldPos = mapPointThroughPortal(held.safePos, src.frame, dst.frame, new THREE.Vector3(), flipY);
      if (normalPush > 0) {
        destHeldPos.addScaledVector(exitNormal, normalPush);
      }
      destHeldQuat = mapQuaternionThroughPortal(held.safeQuat, src.frame, dst.frame, new THREE.Quaternion(), flipY);
      const heldShapes = extractBodyLocalShapes(held.entity.body);
      let heldBlocked = false;
      for (const s of heldShapes) {
        const wPos = s.localOffset.clone().applyQuaternion(destHeldQuat).add(destHeldPos);
        const wRot = destHeldQuat.clone().multiply(s.localQuat);
        this.physics.world.intersectionsWithShape(
          wPos,
          wRot,
          s.shape,
          (col) => {
            if (col.isSensor()) return true;
            if (col.handle === this.player.getColliderHandle()) return true;
            const parent = col.parent();
            if (parent && (parent.handle === this.player.getBody().handle || parent.handle === held.entity.body.handle)) return true;
            if (dst.mode === 'surface' && col.handle === dst.hostColliderHandle) return true;
            heldBlocked = true;
            return false;
          },
          RAPIER.QueryFilterFlags.EXCLUDE_SENSORS
        );
        if (heldBlocked) break;
      }
      if (heldBlocked) {
        if (!silent) this.showFeedback('Held item blocked at exit', 750);
        return false;
      }
    }

    // Transform velocity & view angles
    const incomingVel = this.player.getVelocity();
    const mappedVel = mapDirectionThroughPortal(incomingVel, src.frame, dst.frame, new THREE.Vector3(), flipY);
    if (this.settings.momentumMode === 'stabilize') {
      mappedVel.clampLength(0, 6.0);
    } else {
      mappedVel.clampLength(0, MAX_PLAYER_EXIT_SPEED);
      // Ensure gentle forward emergence along exitNormal when walking slowly into a portal
      const outDot = mappedVel.dot(exitNormal);
      if (outDot < 1.2) {
        mappedVel.addScaledVector(exitNormal, 1.2 - outDot);
      }
    }

    const view = mapPlayerViewAngles(
      this.player.yaw,
      this.player.pitch,
      src.frame,
      dst.frame,
      this.player.viewMode === 'third' ? CONFIG.player.thirdPersonMinPitch : -CONFIG.player.pitchLimitRad,
      this.player.viewMode === 'third' ? CONFIG.player.thirdPersonMaxPitch : CONFIG.player.pitchLimitRad,
      flipY
    );

    this.player.setYawPitch(view.yaw, view.pitch);
    if (!this.settings.reducedRoll && Math.abs(view.rollHint) > 0.02) {
      this.player.setCameraRollImpulse(view.rollHint);
    }
    this.player.teleportPose(mappedCenter, {
      supported: false,
      surfaceNormal: exitNormal,
      preserveMomentum: true,
      overrideVelocity: mappedVel,
    });
    this.player.freezeInterpolation();

    if (held && destHeldPos && destHeldQuat) {
      this.carry.teleportToPose(destHeldPos, destHeldQuat, false);
    }

    if (dst.mode === 'surface' && dst.hostColliderHandle !== undefined) {
      this.playerBypassPortal = dst.slot;
    }

    this.physics.refreshSceneQueries();
    this.effects.notifyCrossing(src.frame, dst.frame, src.slot === 'A', this.reducedEffects);
    this.audio.playPortalCue('cross', 0);
    return true;
  }

  private tryRelocateEntityThrough(
    ent: SliceableEntity,
    shapes: { shape: RAPIER.Shape; localOffset: THREE.Vector3; localQuat: THREE.Quaternion }[],
    entryPos: THREE.Vector3,
    src: PortalEndpoint,
    dst: PortalEndpoint,
    remainingDt: number,
    entrySide: 1 | -1 = 1
  ): boolean {
    const ext = computeShapeHalfExtentsInBasis(shapes, ent.currQuat, src.frame.right, src.frame.up);
    if (src.frame.rx - ext.ex <= 0.04 || src.frame.ry - ext.ey <= 0.04) {
      if (src.slot === 'A') this.exitBlockedWarnA = 0.5;
      else this.exitBlockedWarnB = 0.5;
      return false;
    }

    const exitSide = this.resolveExitSide(dst, entrySide);
    const flipY = entrySide === exitSide;
    const exitNormal = dst.frame.normal.clone().multiplyScalar(exitSide);

    const lv = ent.body.linvel();
    const av = ent.body.angvel();
    const mappedVel = mapDirectionThroughPortal(new THREE.Vector3(lv.x, lv.y, lv.z), src.frame, dst.frame, new THREE.Vector3(), flipY);
    mappedVel.clampLength(0, MAX_FLING_SPEED);
    const mappedAng = mapDirectionThroughPortal(new THREE.Vector3(av.x, av.y, av.z), src.frame, dst.frame, new THREE.Vector3(), flipY);

    const destQuat = mapQuaternionThroughPortal(ent.currQuat, src.frame, dst.frame, new THREE.Quaternion(), flipY);
    const destPos = mapPointThroughPortal(entryPos, src.frame, dst.frame, new THREE.Vector3(), flipY);
    // Ensure positive emergence past exit plane along exitNormal + optional remaining displacement
    const dOutSigned = computeLocalSignedDistance(destPos, dst.frame) * exitSide;
    if (dOutSigned < 0.04) {
      destPos.addScaledVector(exitNormal, 0.04 - dOutSigned);
    }
    if (remainingDt > 0) {
      destPos.addScaledVector(mappedVel, Math.min(remainingDt, 0.016));
    }

    // Validate clearance at destination
    let blocked = false;
    for (const s of shapes) {
      const wPos = s.localOffset.clone().applyQuaternion(destQuat).add(destPos);
      const wRot = destQuat.clone().multiply(s.localQuat);
      this.physics.world.intersectionsWithShape(
        wPos,
        wRot,
        s.shape,
        (col) => {
          if (col.isSensor()) return true;
          if (col.parent()?.handle === ent.body.handle) return true;
          if (dst.mode === 'surface' && col.handle === dst.hostColliderHandle) return true;
          blocked = true;
          return false;
        },
        RAPIER.QueryFilterFlags.EXCLUDE_SENSORS
      );
      if (blocked) break;
    }

    if (blocked) {
      if (src.slot === 'A') this.exitBlockedWarnA = 0.5;
      else this.exitBlockedWarnB = 0.5;
      return false;
    }

    ent.currPos.copy(destPos);
    ent.currQuat.copy(destQuat);
    ent.prevPos.copy(destPos);
    ent.prevQuat.copy(destQuat);
    ent.body.setTranslation(destPos, true);
    ent.body.setRotation(destQuat, true);
    ent.body.setLinvel(mappedVel, true);
    ent.body.setAngvel(mappedAng, true);
    const ccdSpeed = Math.max(15, ent.assembly.boundingRadius * 28);
    ent.body.enableCcd(mappedVel.length() > ccdSpeed && ent.assembly.boundingRadius < 1.35);
    ent.body.wakeUp();
    this.physics.markPortalCrossed(ent);
    this.physics.syncEntityInterpolation(ent);
    this.physics.refreshSceneQueries();

    const dist = this.camera.position.distanceTo(destPos);
    this.effects.notifyCrossing(src.frame, dst.frame, src.slot === 'A', this.reducedEffects);
    this.audio.playPortalCue('cross', dist);
    return true;
  }

  public update(realDt: number, reducedEffects: boolean): void {
    if (!this.active && !this.hasOpenPortals()) return;
    this.reducedEffects = reducedEffects;

    this.exitBlockedWarnA = Math.max(0, this.exitBlockedWarnA - realDt);
    this.exitBlockedWarnB = Math.max(0, this.exitBlockedWarnB - realDt);
    this.poseAge += realDt;
    if (this.poseAction === 'open' && this.poseAge > 0.28) {
      this.poseAction = 'idle';
    }
    if (this.poseAction !== 'idle') {
      this.player.setElementalPose({
        ability: 'portals',
        action: this.poseAction,
        age: this.poseAge,
        holdBlend: this.previewSlot ? 1 : 0,
        twoHanded: this.poseAction === 'open',
      });
    } else if (this.active) {
      this.player.setElementalPose(undefined);
    }

    if (this.previewSlot) {
      this.updatePreviewResolution();
    }

    this.effects.update(
      realDt,
      this.portalA?.frame ?? null,
      this.portalB?.frame ?? null,
      {
        active: this.previewSlot !== null,
        valid: this.previewValid,
        frame: this.previewFrame,
        slot: this.previewSlot ?? 'A',
      },
      this.exitBlockedWarnA > 0,
      this.exitBlockedWarnB > 0,
      this.settings,
      reducedEffects
    );

    // Sync visual clipping proxies for straddling objects & 3P player
    const straddlers: Parameters<PortalEffects['syncStraddlingProxies']>[0] = [];
    if (this.portalA && this.portalB) {
      const pairs: [PortalEndpoint, PortalEndpoint][] = [
        [this.portalA, this.portalB],
        [this.portalB, this.portalA],
      ];

      if (this.player.viewMode === 'third') {
        const pCenter = this.player.getCenterPos();
        for (const [src, dst] of pairs) {
          const d = computeLocalSignedDistance(pCenter, src.frame);
          const loc = portalLocalPoint(pCenter, src.frame);
          if (Math.abs(d) < 0.72 && isInsidePortalEllipse(loc.x, loc.y, src.frame.rx, src.frame.ry, 0.15, 0.15)) {
            const entrySide: 1 | -1 = d >= 0 ? 1 : -1;
            const exitSide = this.resolveExitSide(dst, entrySide);
            straddlers.push({
              kind: 'player',
              playerChar: this.player.character,
              playerRoot: this.player.character.root,
              src: src.frame,
              dst: dst.frame,
              entrySide,
              exitSide,
            });
            break;
          }
        }
      }

      for (const ent of this.physics.movableEntities) {
        for (const [src, dst] of pairs) {
          const d = computeLocalSignedDistance(ent.mesh.position, src.frame);
          const margin = ent.assembly.boundingRadius + 0.12;
          if (d > -margin && d < margin) {
            const loc = portalLocalPoint(ent.mesh.position, src.frame);
            if (isInsidePortalEllipse(loc.x, loc.y, src.frame.rx, src.frame.ry, 0.02, 0.02)) {
              const entrySide: 1 | -1 = d >= 0 ? 1 : -1;
              const exitSide = this.resolveExitSide(dst, entrySide);
              straddlers.push({
                kind: 'entity',
                entity: ent,
                src: src.frame,
                dst: dst.frame,
                entrySide,
                exitSide,
              });
              break;
            }
          }
        }
      }
    }
    this.effects.syncStraddlingProxies(straddlers);
  }

  public tryRelocateExternalActor(
    prevPos: THREE.Vector3,
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    forward: THREE.Vector3,
    radius: number,
    track: { rearmSlot: 'A' | 'B' | null; rearmExitSign: 1 | -1; lastD_A: number; lastD_B: number },
    capsule?: { halfHeight: number; collider: RAPIER.Collider },
  ): boolean {
    if (!this.portalA || !this.portalB) return false;

    if (track.rearmSlot) {
      const ep = track.rearmSlot === 'A' ? this.portalA : this.portalB;
      const loc = portalLocalPoint(pos, ep.frame);
      const signedDepth = loc.z * track.rearmExitSign;
      if (!isInsidePortalEllipse(loc.x, loc.y, ep.frame.rx, ep.frame.ry, radius * 0.85, radius * 0.85) || signedDepth > radius + 0.16 || signedDepth < -radius - 0.16) {
        track.rearmSlot = null;
      }
    }

    const pairs: [PortalEndpoint, PortalEndpoint][] = [
      [this.portalA, this.portalB],
      [this.portalB, this.portalA],
    ];
    for (const [src, dst] of pairs) {
      const prevD = track.rearmSlot === src.slot ? 0 : portalLocalPoint(prevPos, src.frame).z;
      const currLoc = portalLocalPoint(pos, src.frame);
      const currD = currLoc.z;
      if (src.slot === 'A') track.lastD_A = currD;
      else track.lastD_B = currD;

      if (track.rearmSlot === src.slot) continue;

      let entrySide: 1 | -1 | null = null;
      let hitT = 0;
      const surfaceEntry = capsule && src.mode === 'surface' ?
        radius + capsule.halfHeight * Math.abs(src.frame.normal.y) + .13 : .08;
      if (prevD > 0 && currD <= surfaceEntry && vel.dot(src.frame.normal) <= (capsule ? -.12 : .35)) {
        entrySide = 1;
        hitT = prevD / Math.max(1e-4, prevD - currD);
      } else if (src.mode === 'free' && prevD < 0 && currD >= -0.08 && vel.dot(src.frame.normal) >= -0.35) {
        entrySide = -1;
        hitT = -prevD / Math.max(1e-4, currD - prevD);
      }
      if (!entrySide) continue;

      const crossPt = new THREE.Vector3().lerpVectors(prevPos, pos, THREE.MathUtils.clamp(hitT, 0, 1));
      const crossLoc = portalLocalPoint(crossPt, src.frame);
      const horizontal = capsule ? radius + capsule.halfHeight * Math.abs(src.frame.right.y) : radius * .4;
      const vertical = capsule ? radius + capsule.halfHeight * Math.abs(src.frame.up.y) : radius * .4;
      if (!isInsidePortalEllipse(crossLoc.x, crossLoc.y, src.frame.rx, src.frame.ry, horizontal, vertical)) continue;

      const exitSide = this.resolveExitSide(dst, entrySide);
      if (this.testExitCorridorBlocked(dst.frame, dst.hostColliderHandle, exitSide)) continue;

      const flipY = entrySide === exitSide;
      const clampedEntry = src.frame.center
        .clone()
        .addScaledVector(src.frame.right, THREE.MathUtils.clamp(crossLoc.x, -src.frame.rx * 0.65, src.frame.rx * 0.65))
        .addScaledVector(src.frame.up, THREE.MathUtils.clamp(crossLoc.y, -src.frame.ry * 0.65, src.frame.ry * 0.65));

      const exitExtent = radius + (capsule?.halfHeight ?? 0) * Math.abs(dst.frame.normal.y);
      const outPos = mapPointThroughPortal(clampedEntry, src.frame, dst.frame, new THREE.Vector3(), flipY)
        .addScaledVector(dst.frame.normal, exitSide * (exitExtent + 0.14));
      if (Math.abs(dst.frame.normal.y) > 0.7) {
        outPos.y = Math.max(outPos.y, getTerrainHeight(outPos.x, outPos.z) + radius + (capsule?.halfHeight ?? .45) + .03);
      }
      if (capsule && this.physics.world.intersectionWithShape(outPos, { x: 0, y: 0, z: 0, w: 1 },
        new RAPIER.Capsule(capsule.halfHeight, radius - .018), RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
        undefined, capsule.collider)) continue;
      const outVel = mapDirectionThroughPortal(vel, src.frame, dst.frame, new THREE.Vector3(), flipY);
      const outFwd = mapDirectionThroughPortal(forward, src.frame, dst.frame, new THREE.Vector3(), flipY);
      outFwd.y = 0;
      if (outFwd.lengthSq() > 1e-5) outFwd.normalize();

      pos.copy(outPos);
      vel.copy(outVel);
      forward.copy(outFwd);
      track.rearmSlot = dst.slot;
      track.rearmExitSign = exitSide;

      const dist = outPos.distanceTo(this.player.getCenterPos());
      const pan = Math.max(-0.85, Math.min(0.85, (outPos.x - this.player.getCenterPos().x) * 0.04));
      this.audio.playPortalCue('cross', dist, pan, dst.slot);
      this.effects.notifyCrossing(src.frame, dst.frame, src.slot === 'A', this.reducedEffects);
      return true;
    }
    return false;
  }

  public renderViews(renderer: THREE.WebGLRenderer, scene: THREE.Scene, quality: QualityPreset): void {
    if (!this.active && !this.hasLinkedPair()) return;
    this.effects.renderPortalViews(
      renderer,
      scene,
      this.camera,
      this.portalA?.frame ?? null,
      this.portalB?.frame ?? null,
      this.settings,
      quality,
      this.portalA?.mode ?? 'free',
      this.portalB?.mode ?? 'free'
    );
  }

  public getHudSnapshot(): PortalHudSnapshot {
    const linked = !!(this.portalA && this.portalB);
    let reticleLabel = '';
    let reticleTone: PortalHudSnapshot['reticleTone'] = '';
    let reticleSub = '';

    if (this.previewSlot) {
      reticleLabel = this.previewValid
        ? `Portal ${this.previewSlot} · ${this.placementMode === 'surface' ? 'Surface' : `${this.settings.freeDistance.toFixed(0)} m`}`
        : this.previewReason || `Invalid Portal ${this.previewSlot}`;
      reticleTone = this.previewValid ? 'ready' : 'blocked';
      reticleSub =
        this.placementMode === 'free'
          ? 'Release to open · Wheel distance · [ ] Size · Alt+Mouse Tilt · Esc Cancel'
          : 'Release to mount · [ ] Size · Alt+Mouse Tilt · Esc Cancel';
    } else if (this.exitBlockedWarnA > 0 || this.exitBlockedWarnB > 0) {
      reticleLabel = 'Exit blocked';
      reticleTone = 'warn';
    }

    return {
      placementMode: this.placementMode,
      surfaceEnabled: this.settings.surfacePlacementEnabled,
      portalAOpen: this.portalA !== null,
      portalBOpen: this.portalB !== null,
      linked,
      previewActive: this.previewSlot !== null,
      previewSlot: this.previewSlot,
      previewValid: this.previewValid,
      previewReason: this.previewReason,
      freeDistance: this.settings.freeDistance,
      apertureWidth: this.settings.apertureWidth,
      apertureHeight: this.settings.apertureHeight,
      momentumMode: this.settings.momentumMode,
      exitBlockedA: this.exitBlockedWarnA > 0,
      exitBlockedB: this.exitBlockedWarnB > 0,
      reticleLabel,
      reticleTone,
      reticleSub,
    };
  }
}
