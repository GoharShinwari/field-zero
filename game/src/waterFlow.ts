import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { QualityPreset } from './config';
import { FireGrid } from './fireBending';
import { getEntityMass } from './forces';
import { MaterialStateRegistry } from './materialState';
import { PhysicsRegistry, SliceableEntity } from './physics';
import { getTerrainHeight, waterAt } from './terrain';
import { VALLEY, WORLD_BOUNDS } from './worldLayout';

const PATCH_N = 32;
const CELL_COUNT = PATCH_N * PATCH_N;
const CELL_SIZE = 0.75;
const CELL_AREA = CELL_SIZE * CELL_SIZE;
const PATCH_SPAN = PATCH_N * CELL_SIZE; // 24m x 24m
const MAX_PATCHES = 2;
const STEP_DT = 1 / 15;
const PIPE_CONDUCTANCE = 14.5;
const MAX_FLOW_SPEED = 6.5;
const RIVER_DRAIN_RATE = 0.34;
const BORDER_DRAIN_RATE = 0.09;
const EVAP_RATE = 0.0014;
const MIN_DEPTH_THRESHOLD = 0.0005;

export interface WaterConservationLedger {
  drawnFromRiver: number;
  createdSandbox: number;
  frozenToIce: number;
  returnedFromIce: number;
  drainedToRiver: number;
  evaporated: number;
}

interface WaterPatch {
  id: number;
  originX: number;
  originZ: number;
  bed: Float32Array;
  depth: Float32Array;
  nextDepth: Float32Array;
  fluxR: Float32Array;
  fluxD: Float32Array;
  vx: Float32Array;
  vz: Float32Array;
  blocked: Uint8Array;
  isRiver: Uint8Array;
  wetness: Float32Array;
  terrainRevision: number;
  activeVolume: number;
  dryTime: number;
  mesh: THREE.Mesh;
  geometry: THREE.BufferGeometry;
  material: THREE.MeshStandardMaterial;
  posAttr: THREE.BufferAttribute;
  colAttr: THREE.BufferAttribute;
}

export interface WaterPatchSnapshot {
  id: number;
  originX: number;
  originZ: number;
  depth: Float32Array;
  vx: Float32Array;
  vz: Float32Array;
  wetness: Float32Array;
  terrainRevision: number;
  activeVolume: number;
  dryTime: number;
}

export interface WaterFlowSnapshot {
  patches: WaterPatchSnapshot[];
  ledger: WaterConservationLedger;
  simClock: number;
  simAccum: number;
}

export interface LocalWaterSample {
  patchId: number;
  depth: number;
  bedY: number;
  surfaceY: number;
  vx: number;
  vz: number;
}

export class WaterFlowSystem {
  private scene: THREE.Scene;
  private physics: PhysicsRegistry;
  private getTerrainEditRevision: () => number;
  private patches: WaterPatch[] = [];
  private nextPatchId = 1;
  private simAccum = 0;
  private simClock = 0;
  private enabled = true;
  private quality: QualityPreset = 'high';
  private effectIntensity = 0.9;

  public readonly ledger: WaterConservationLedger = {
    drawnFromRiver: 0,
    createdSandbox: 0,
    frozenToIce: 0,
    returnedFromIce: 0,
    drainedToRiver: 0,
    evaporated: 0,
  };

  // Preallocated scratch buffers
  private readonly testShape = new RAPIER.Cuboid(0.24, 0.34, 0.24);
  private readonly testQuat = { x: 0, y: 0, z: 0, w: 1 };
  private readonly tempVec = new THREE.Vector3();
  private readonly tempForce = new THREE.Vector3();
  private readonly buoyQueryHalf = new THREE.Vector3(12, 3, 12);

  constructor(
    scene: THREE.Scene,
    physics: PhysicsRegistry,
    getTerrainEditRevision: () => number
  ) {
    this.scene = scene;
    this.physics = physics;
    this.getTerrainEditRevision = getTerrainEditRevision;
  }

  public configure(enabled: boolean, quality: QualityPreset, effectIntensity: number): void {
    this.enabled = enabled;
    this.quality = quality;
    this.effectIntensity = Math.max(0, Math.min(1, effectIntensity));
    for (const patch of this.patches) {
      patch.mesh.visible = this.enabled && patch.activeVolume > 0.001;
    }
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public reset(): void {
    for (const patch of this.patches) {
      this.scene.remove(patch.mesh);
      patch.geometry.dispose();
      patch.material.dispose();
    }
    this.patches.length = 0;
    this.simAccum = 0;
    this.simClock = 0;
    this.ledger.drawnFromRiver = 0;
    this.ledger.createdSandbox = 0;
    this.ledger.frozenToIce = 0;
    this.ledger.returnedFromIce = 0;
    this.ledger.drainedToRiver = 0;
    this.ledger.evaporated = 0;
  }

  public getActivePatchCount(): number {
    return this.patches.length;
  }

  public getTotalPooledVolume(): number {
    let sum = 0;
    for (const p of this.patches) sum += p.activeVolume;
    return sum;
  }

  public exportSnapshot(): WaterFlowSnapshot {
    return {
      patches: this.patches.map((p) => ({
        id: p.id,
        originX: p.originX,
        originZ: p.originZ,
        depth: new Float32Array(p.depth),
        vx: new Float32Array(p.vx),
        vz: new Float32Array(p.vz),
        wetness: new Float32Array(p.wetness),
        terrainRevision: p.terrainRevision,
        activeVolume: p.activeVolume,
        dryTime: p.dryTime,
      })),
      ledger: { ...this.ledger },
      simClock: this.simClock,
      simAccum: this.simAccum,
    };
  }

  public restoreSnapshot(snap: WaterFlowSnapshot): void {
    for (const patch of this.patches) {
      this.scene.remove(patch.mesh);
      patch.geometry.dispose();
      patch.material.dispose();
    }
    this.patches.length = 0;
    this.simAccum = snap.simAccum;
    this.simClock = snap.simClock;
    Object.assign(this.ledger, snap.ledger);

    for (const sp of snap.patches) {
      const patch = this.createPatch(sp.originX, sp.originZ);
      patch.id = sp.id;
      this.nextPatchId = Math.max(this.nextPatchId, sp.id + 1);
      patch.depth.set(sp.depth);
      patch.vx.set(sp.vx);
      patch.vz.set(sp.vz);
      patch.wetness.set(sp.wetness);
      patch.activeVolume = sp.activeVolume;
      patch.dryTime = sp.dryTime;
      this.syncPatchTerrain(patch, true);
      this.updatePatchMesh(patch);
    }
  }

  public recordRiverDraw(vol: number): void {
    this.ledger.drawnFromRiver += Math.max(0, vol);
  }

  public recordSandboxCreate(vol: number): void {
    this.ledger.createdSandbox += Math.max(0, vol);
  }

  public recordFreeze(vol: number): void {
    this.ledger.frozenToIce += Math.max(0, vol);
  }

  public recordIceThaw(vol: number): void {
    this.ledger.returnedFromIce += Math.max(0, vol);
  }

  private findContainingPatch(wx: number, wz: number): WaterPatch | null {
    for (const p of this.patches) {
      if (
        wx >= p.originX &&
        wx < p.originX + PATCH_SPAN &&
        wz >= p.originZ &&
        wz < p.originZ + PATCH_SPAN
      ) {
        return p;
      }
    }
    return null;
  }

  private computeNonOverlappingOrigin(wx: number, wz: number, avoid?: WaterPatch): { originX: number; originZ: number } {
    // Snap origin to CELL_SIZE grid centered near (wx, wz)
    let ox = Math.round((wx - PATCH_SPAN * 0.5) / CELL_SIZE) * CELL_SIZE;
    let oz = Math.round((wz - PATCH_SPAN * 0.5) / CELL_SIZE) * CELL_SIZE;

    // Keep within editable valley bounds
    const maxBound = WORLD_BOUNDS.innerEdge + 10 - PATCH_SPAN;
    const minBound = -(WORLD_BOUNDS.innerEdge + 10);
    ox = Math.max(minBound, Math.min(maxBound, ox));
    oz = Math.max(minBound, Math.min(maxBound, oz));

    if (!avoid) return { originX: ox, originZ: oz };

    // Ensure strict non-overlap with `avoid`: either separated in X or separated in Z,
    // while still keeping (wx, wz) inside the newly placed [ox, ox+PATCH_SPAN) x [oz, oz+PATCH_SPAN).
    const overlapX = ox < avoid.originX + PATCH_SPAN && ox + PATCH_SPAN > avoid.originX;
    const overlapZ = oz < avoid.originZ + PATCH_SPAN && oz + PATCH_SPAN > avoid.originZ;
    if (!overlapX || !overlapZ) return { originX: ox, originZ: oz };

    if (wx >= avoid.originX + PATCH_SPAN) {
      ox = avoid.originX + PATCH_SPAN;
    } else if (wx < avoid.originX) {
      ox = avoid.originX - PATCH_SPAN;
    } else if (wz >= avoid.originZ + PATCH_SPAN) {
      oz = avoid.originZ + PATCH_SPAN;
    } else if (wz < avoid.originZ) {
      oz = avoid.originZ - PATCH_SPAN;
    }
    return { originX: ox, originZ: oz };
  }

  private createPatch(originX: number, originZ: number): WaterPatch {
    const geom = new THREE.BufferGeometry();
    const gridN = PATCH_N + 1;
    const vertCount = gridN * gridN;
    const positions = new Float32Array(vertCount * 3);
    const colors = new Float32Array(vertCount * 4);
    const normals = new Float32Array(vertCount * 3);
    for (let i = 0; i < vertCount; i++) {
      normals[i * 3 + 1] = 1;
    }

    const indices: number[] = [];
    for (let iz = 0; iz < PATCH_N; iz++) {
      for (let ix = 0; ix < PATCH_N; ix++) {
        const a = iz * gridN + ix;
        const b = a + 1;
        const c = (iz + 1) * gridN + ix;
        const d = c + 1;
        indices.push(a, c, b, b, c, d);
      }
    }

    const posAttr = new THREE.BufferAttribute(positions, 3);
    const colAttr = new THREE.BufferAttribute(colors, 4);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    colAttr.setUsage(THREE.DynamicDrawUsage);

    geom.setAttribute('position', posAttr);
    geom.setAttribute('color', colAttr);
    geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geom.setIndex(indices);

    const material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      transparent: true,
      roughness: 0.14,
      metalness: 0.08,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    const mesh = new THREE.Mesh(geom, material);
    mesh.renderOrder = 3;
    mesh.frustumCulled = false;
    mesh.visible = false;
    this.scene.add(mesh);

    const patch: WaterPatch = {
      id: this.nextPatchId++,
      originX,
      originZ,
      bed: new Float32Array(CELL_COUNT),
      depth: new Float32Array(CELL_COUNT),
      nextDepth: new Float32Array(CELL_COUNT),
      fluxR: new Float32Array(CELL_COUNT),
      fluxD: new Float32Array(CELL_COUNT),
      vx: new Float32Array(CELL_COUNT),
      vz: new Float32Array(CELL_COUNT),
      blocked: new Uint8Array(CELL_COUNT),
      isRiver: new Uint8Array(CELL_COUNT),
      wetness: new Float32Array(CELL_COUNT),
      terrainRevision: -1,
      activeVolume: 0,
      dryTime: 0,
      mesh,
      geometry: geom,
      material,
      posAttr,
      colAttr,
    };

    this.syncPatchTerrain(patch, true);
    this.patches.push(patch);
    return patch;
  }

  private removePatch(index: number): void {
    const patch = this.patches[index];
    if (!patch) return;
    if (patch.activeVolume > 0) {
      this.ledger.evaporated += patch.activeVolume;
    }
    this.scene.remove(patch.mesh);
    patch.geometry.dispose();
    patch.material.dispose();
    this.patches.splice(index, 1);
  }

  private ensurePatchAt(wx: number, wz: number): WaterPatch | null {
    if (!this.enabled) return null;
    const existing = this.findContainingPatch(wx, wz);
    if (existing) return existing;

    if (this.patches.length < MAX_PATCHES) {
      const origin = this.computeNonOverlappingOrigin(wx, wz, this.patches[0]);
      return this.createPatch(origin.originX, origin.originZ);
    }

    // Recycle the patch with smaller active volume
    let evictIdx = 0;
    if (this.patches.length > 1 && this.patches[1].activeVolume < this.patches[0].activeVolume) {
      evictIdx = 1;
    }
    this.removePatch(evictIdx);
    const origin = this.computeNonOverlappingOrigin(wx, wz, this.patches[0]);
    return this.createPatch(origin.originX, origin.originZ);
  }

  private syncPatchTerrain(patch: WaterPatch, scanObstacles: boolean): void {
    const rev = this.getTerrainEditRevision();
    const world = this.physics.world;
    for (let iz = 0; iz < PATCH_N; iz++) {
      const cz = patch.originZ + (iz + 0.5) * CELL_SIZE;
      for (let ix = 0; ix < PATCH_N; ix++) {
        const idx = iz * PATCH_N + ix;
        const cx = patch.originX + (ix + 0.5) * CELL_SIZE;
        const bed = getTerrainHeight(cx, cz);
        patch.bed[idx] = bed;
        patch.isRiver[idx] = waterAt(cx, cz) !== null ? 1 : 0;

        if (scanObstacles && world) {
          let blocked = false;
          world.intersectionsWithShape(
            { x: cx, y: bed + 0.58, z: cz },
            this.testQuat,
            this.testShape,
            (collider) => {
              if (!this.physics.isTerrain(collider)) {
                blocked = true;
                return false;
              }
              return true;
            },
            RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC | RAPIER.QueryFilterFlags.EXCLUDE_SENSORS
          );
          patch.blocked[idx] = blocked ? 1 : 0;
        }
      }
    }
    patch.terrainRevision = rev;
  }

  public refreshObstacles(): void {
    for (const patch of this.patches) {
      this.syncPatchTerrain(patch, true);
    }
  }

  /**
   * Inject conserved water volume (m³) into local shallow-flow simulation (or river directly).
   * Always returns true; tracks whether absorbed by river or local patch.
   */
  public addVolume(
    wx: number,
    wz: number,
    volume: number,
    impulseVx = 0,
    impulseVz = 0
  ): boolean {
    if (volume <= 0.0001) return false;

    const river = waterAt(wx, wz);
    if (river) {
      this.ledger.drainedToRiver += volume;
      return true;
    }

    if (!this.enabled) {
      this.ledger.evaporated += volume;
      return false;
    }

    const patch = this.ensurePatchAt(wx, wz);
    if (!patch) {
      this.ledger.evaporated += volume;
      return false;
    }

    if (patch.terrainRevision !== this.getTerrainEditRevision()) {
      this.syncPatchTerrain(patch, true);
    }

    const cix = Math.max(0, Math.min(PATCH_N - 1, Math.floor((wx - patch.originX) / CELL_SIZE)));
    const ciz = Math.max(0, Math.min(PATCH_N - 1, Math.floor((wz - patch.originZ) / CELL_SIZE)));

    const targets: { idx: number; weight: number }[] = [];
    let weightSum = 0;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const ix = cix + dx;
        const iz = ciz + dz;
        if (ix < 0 || ix >= PATCH_N || iz < 0 || iz >= PATCH_N) continue;
        const idx = iz * PATCH_N + ix;
        if (patch.blocked[idx]) continue;
        const w = dx === 0 && dz === 0 ? 2.2 : dx === 0 || dz === 0 ? 1.0 : 0.55;
        targets.push({ idx, weight: w });
        weightSum += w;
      }
    }

    if (targets.length === 0) {
      // Fallback: nearest unblocked cell in patch, else track evaporation explicitly
      const fallbackIdx = ciz * PATCH_N + cix;
      patch.blocked[fallbackIdx] = 0;
      targets.push({ idx: fallbackIdx, weight: 1 });
      weightSum = 1;
    }

    for (const t of targets) {
      const shareVol = (volume * t.weight) / weightSum;
      patch.depth[t.idx] += shareVol / CELL_AREA;
      patch.wetness[t.idx] = Math.min(1, patch.wetness[t.idx] + 0.75);
      patch.vx[t.idx] = Math.max(-MAX_FLOW_SPEED, Math.min(MAX_FLOW_SPEED, patch.vx[t.idx] + impulseVx * 0.45));
      patch.vz[t.idx] = Math.max(-MAX_FLOW_SPEED, Math.min(MAX_FLOW_SPEED, patch.vz[t.idx] + impulseVz * 0.45));
    }
    patch.activeVolume += volume;
    patch.dryTime = 0;
    patch.mesh.visible = true;
    return true;
  }

  public sampleSurfaceAt(wx: number, wz: number): LocalWaterSample | null {
    const patch = this.findContainingPatch(wx, wz);
    if (!patch) return null;
    const ix = Math.max(0, Math.min(PATCH_N - 1, Math.floor((wx - patch.originX) / CELL_SIZE)));
    const iz = Math.max(0, Math.min(PATCH_N - 1, Math.floor((wz - patch.originZ) / CELL_SIZE)));
    const idx = iz * PATCH_N + ix;
    const d = patch.depth[idx];
    if (d <= 0.002) return null;
    return {
      patchId: patch.id,
      depth: d,
      bedY: patch.bed[idx],
      surfaceY: patch.bed[idx] + d,
      vx: patch.vx[idx],
      vz: patch.vz[idx],
    };
  }

  public applySpatialFlow(center: THREE.Vector3, radius: number, impulse: number,
    forward?: THREE.Vector3, coneCos = 0): void {
    if (!this.enabled) return;
    for (const patch of this.patches) {
      const minX = Math.max(0, Math.floor((center.x - radius - patch.originX) / CELL_SIZE));
      const maxX = Math.min(PATCH_N - 1, Math.floor((center.x + radius - patch.originX) / CELL_SIZE));
      const minZ = Math.max(0, Math.floor((center.z - radius - patch.originZ) / CELL_SIZE));
      const maxZ = Math.min(PATCH_N - 1, Math.floor((center.z + radius - patch.originZ) / CELL_SIZE));
      if (minX > maxX || minZ > maxZ) continue;
      // Accumulate transport before applying it so a parcel can move only once per impulse.
      const changes = patch.nextDepth;
      changes.fill(0);
      for (let z = minZ; z <= maxZ; z++) {
        for (let x = minX; x <= maxX; x++) {
          const idx = z * PATCH_N + x;
          if (patch.depth[idx] < 0.008 || patch.blocked[idx]) continue;
          const dx = patch.originX + (x + 0.5) * CELL_SIZE - center.x;
          const dz = patch.originZ + (z + 0.5) * CELL_SIZE - center.z;
          const dy = patch.bed[idx] + patch.depth[idx] - center.y;
          const distance = Math.hypot(dx, dy, dz);
          if (distance < 0.08 || distance >= radius) continue;
          if (forward && dx * forward.x + dy * forward.y + dz * forward.z < coneCos * distance) continue;
          const dv = impulse * (1 - distance / radius) ** 2 / distance;
          const vx = dx * dv;
          const vz = dz * dv;
          patch.vx[idx] = THREE.MathUtils.clamp(patch.vx[idx] + vx, -MAX_FLOW_SPEED, MAX_FLOW_SPEED);
          patch.vz[idx] = THREE.MathUtils.clamp(patch.vz[idx] + vz, -MAX_FLOW_SPEED, MAX_FLOW_SPEED);
          const moveX = x + Math.sign(vx);
          const moveZ = z + Math.sign(vz);
          const depth = patch.depth[idx];
          const right = idx + Math.sign(vx);
          const down = idx + Math.sign(vz) * PATCH_N;
          if (moveX >= 0 && moveX < PATCH_N && !patch.blocked[right]) {
            const transfer = depth * Math.min(0.28, Math.abs(vx) * 0.14);
            changes[idx] -= transfer;
            changes[right] += transfer;
          }
          if (moveZ >= 0 && moveZ < PATCH_N && !patch.blocked[down]) {
            const transfer = depth * Math.min(0.28, Math.abs(vz) * 0.14);
            changes[idx] -= transfer;
            changes[down] += transfer;
          }
        }
      }
      for (let i = 0; i < CELL_COUNT; i++) patch.depth[i] += changes[i];
    }
  }

  public sampleSourceInRadius(wx: number, wz: number, radius = 2.0): { available: number; height: number } | null {
    const patch = this.findContainingPatch(wx, wz);
    if (!patch || patch.activeVolume <= 0.008) return null;
    const cix = Math.floor((wx - patch.originX) / CELL_SIZE);
    const ciz = Math.floor((wz - patch.originZ) / CELL_SIZE);
    const rCells = Math.ceil(radius / CELL_SIZE);
    let vol = 0;
    let maxH = -Infinity;
    for (let dz = -rCells; dz <= rCells; dz++) {
      for (let dx = -rCells; dx <= rCells; dx++) {
        const ix = cix + dx;
        const iz = ciz + dz;
        if (ix < 0 || ix >= PATCH_N || iz < 0 || iz >= PATCH_N) continue;
        if (dx * dx + dz * dz > rCells * rCells + 1) continue;
        const idx = iz * PATCH_N + ix;
        const d = patch.depth[idx];
        if (d > 0.002) {
          vol += d * CELL_AREA;
          maxH = Math.max(maxH, patch.bed[idx] + d);
        }
      }
    }
    if (vol <= 0.015) return null;
    return { available: vol, height: maxH };
  }

  public drawVolumeFromPatch(wx: number, wz: number, requested: number, radius = 2.4): number {
    if (requested <= 0) return 0;
    const patch = this.findContainingPatch(wx, wz);
    if (!patch || patch.activeVolume <= 0.001) return 0;

    const cix = Math.floor((wx - patch.originX) / CELL_SIZE);
    const ciz = Math.floor((wz - patch.originZ) / CELL_SIZE);
    const rCells = Math.ceil(radius / CELL_SIZE);
    const cells: number[] = [];
    let avail = 0;
    for (let dz = -rCells; dz <= rCells; dz++) {
      for (let dx = -rCells; dx <= rCells; dx++) {
        const ix = cix + dx;
        const iz = ciz + dz;
        if (ix < 0 || ix >= PATCH_N || iz < 0 || iz >= PATCH_N) continue;
        if (dx * dx + dz * dz > rCells * rCells + 1) continue;
        const idx = iz * PATCH_N + ix;
        if (patch.depth[idx] > 0.001) {
          cells.push(idx);
          avail += patch.depth[idx] * CELL_AREA;
        }
      }
    }
    if (avail <= 0.001 || cells.length === 0) return 0;
    const takeFrac = Math.min(1, requested / avail);
    let taken = 0;
    for (const idx of cells) {
      const cellVol = patch.depth[idx] * CELL_AREA;
      const takeVol = cellVol * takeFrac;
      patch.depth[idx] = Math.max(0, (cellVol - takeVol) / CELL_AREA);
      taken += takeVol;
    }
    patch.activeVolume = Math.max(0, patch.activeVolume - taken);
    return taken;
  }

  public step(
    worldDt: number,
    fireGrid: FireGrid,
    materialState: MaterialStateRegistry,
    splashCb?: (position: THREE.Vector3, strength: number) => void
  ): void {
    this.simClock += worldDt;
    if (!this.enabled || this.patches.length === 0) return;

    const rev = this.getTerrainEditRevision();
    for (const patch of this.patches) {
      if (patch.terrainRevision !== rev) {
        this.syncPatchTerrain(patch, true);
      }
    }

    this.simAccum = Math.min(STEP_DT * 3, this.simAccum + worldDt);
    while (this.simAccum >= STEP_DT) {
      this.simAccum -= STEP_DT;
      this.stepSimulation(STEP_DT, fireGrid, materialState, splashCb);
    }

    // Visual update of meshes (smooth interpolation & quality-aware frequency)
    for (const patch of this.patches) {
      this.updatePatchMesh(patch);
    }
  }

  private stepSimulation(
    dt: number,
    fireGrid: FireGrid,
    materialState: MaterialStateRegistry,
    splashCb?: (position: THREE.Vector3, strength: number) => void
  ): void {
    for (let pi = this.patches.length - 1; pi >= 0; pi--) {
      const patch = this.patches[pi];
      const { bed, depth, nextDepth, fluxR, fluxD, blocked, isRiver, wetness, vx, vz } = patch;

      // 1. Virtual-pipe flux proposal along +X (fluxR) and +Z (fluxD)
      fluxR.fill(0);
      fluxD.fill(0);
      const pipeCoeff = PIPE_CONDUCTANCE * dt;
      const maxFluxPerCell = (CELL_AREA * 0.45) / dt;

      for (let iz = 0; iz < PATCH_N; iz++) {
        for (let ix = 0; ix < PATCH_N; ix++) {
          const i = iz * PATCH_N + ix;
          if (blocked[i]) continue;
          const hi = bed[i] + depth[i];

          if (ix + 1 < PATCH_N) {
            const ir = i + 1;
            if (!blocked[ir]) {
              const diff = hi - (bed[ir] + depth[ir]);
              if (diff > 0.0004 && depth[i] > MIN_DEPTH_THRESHOLD) {
                fluxR[i] = Math.min(maxFluxPerCell, diff * pipeCoeff);
              } else if (diff < -0.0004 && depth[ir] > MIN_DEPTH_THRESHOLD) {
                fluxR[i] = -Math.min(maxFluxPerCell, -diff * pipeCoeff);
              }
            }
          }

          if (iz + 1 < PATCH_N) {
            const id = i + PATCH_N;
            if (!blocked[id]) {
              const diff = hi - (bed[id] + depth[id]);
              if (diff > 0.0004 && depth[i] > MIN_DEPTH_THRESHOLD) {
                fluxD[i] = Math.min(maxFluxPerCell, diff * pipeCoeff);
              } else if (diff < -0.0004 && depth[id] > MIN_DEPTH_THRESHOLD) {
                fluxD[i] = -Math.min(maxFluxPerCell, -diff * pipeCoeff);
              }
            }
          }
        }
      }

      // 2. Scale outgoing fluxes per cell strictly by available volume so depth >= 0 always holds
      const outScale = new Float32Array(CELL_COUNT);
      for (let iz = 0; iz < PATCH_N; iz++) {
        for (let ix = 0; ix < PATCH_N; ix++) {
          const i = iz * PATCH_N + ix;
          let totalOut = 0;
          if (fluxR[i] > 0) totalOut += fluxR[i];
          if (ix > 0 && fluxR[i - 1] < 0) totalOut += -fluxR[i - 1];
          if (fluxD[i] > 0) totalOut += fluxD[i];
          if (iz > 0 && fluxD[i - PATCH_N] < 0) totalOut += -fluxD[i - PATCH_N];

          const avail = (depth[i] * CELL_AREA) / dt;
          outScale[i] = totalOut > avail && totalOut > 1e-9 ? avail / totalOut : 1;
        }
      }

      for (let iz = 0; iz < PATCH_N; iz++) {
        for (let ix = 0; ix < PATCH_N; ix++) {
          const i = iz * PATCH_N + ix;
          if (fluxR[i] > 0) fluxR[i] *= outScale[i];
          else if (fluxR[i] < 0 && ix + 1 < PATCH_N) fluxR[i] *= outScale[i + 1];

          if (fluxD[i] > 0) fluxD[i] *= outScale[i];
          else if (fluxD[i] < 0 && iz + 1 < PATCH_N) fluxD[i] *= outScale[i + PATCH_N];
        }
      }

      // 3. Apply flux divergence simultaneously into nextDepth + explicit drain & evaporation
      let totalVol = 0;
      for (let iz = 0; iz < PATCH_N; iz++) {
        const cz = patch.originZ + (iz + 0.5) * CELL_SIZE;
        for (let ix = 0; ix < PATCH_N; ix++) {
          const i = iz * PATCH_N + ix;
          const fl = ix > 0 ? fluxR[i - 1] : 0;
          const fr = ix + 1 < PATCH_N ? fluxR[i] : 0;
          const fu = iz > 0 ? fluxD[i - PATCH_N] : 0;
          const fd = iz + 1 < PATCH_N ? fluxD[i] : 0;

          const dV = (fl - fr + fu - fd) * dt;
          let h = Math.max(0, depth[i] + dV / CELL_AREA);

          // Velocity estimate (m/s)
          const avgH = Math.max(0.05, 0.5 * (depth[i] + h));
          const flowX = (0.5 * (fl + fr)) / (CELL_SIZE * avgH);
          const flowZ = (0.5 * (fu + fd)) / (CELL_SIZE * avgH);
          vx[i] = Math.max(-MAX_FLOW_SPEED, Math.min(MAX_FLOW_SPEED, vx[i] * 0.65 + flowX * 0.35));
          vz[i] = Math.max(-MAX_FLOW_SPEED, Math.min(MAX_FLOW_SPEED, vz[i] * 0.65 + flowZ * 0.35));

          // Open river drain or boundary outflow
          if (h > 0) {
            if (isRiver[i]) {
              const drain = Math.min(h, RIVER_DRAIN_RATE * dt);
              h -= drain;
              this.ledger.drainedToRiver += drain * CELL_AREA;
              if (drain * CELL_AREA > 0.008 && splashCb && Math.random() < 0.08) {
                splashCb(this.tempVec.set(patch.originX + (ix + 0.5) * CELL_SIZE, VALLEY.waterLevel, cz), 0.35);
              }
            } else if (ix === 0 || ix === PATCH_N - 1 || iz === 0 || iz === PATCH_N - 1) {
              const bleed = Math.min(h, BORDER_DRAIN_RATE * dt);
              h -= bleed;
              this.ledger.drainedToRiver += bleed * CELL_AREA;
            } else if (h < 0.018) {
              const evap = Math.min(h, EVAP_RATE * dt);
              h -= evap;
              this.ledger.evaporated += evap * CELL_AREA;
            }
          }

          if (h < MIN_DEPTH_THRESHOLD) {
            this.ledger.evaporated += h * CELL_AREA;
            h = 0;
          }

          nextDepth[i] = h;
          totalVol += h * CELL_AREA;

          if (h > 0.004) {
            wetness[i] = Math.min(1, wetness[i] + 0.3 * dt + Math.min(0.4, h * 3));
            // Extinguish nearby active fire cells
            const cx = patch.originX + (ix + 0.5) * CELL_SIZE;
            if (fireGrid.getCellCount() > 0 && ((ix + iz) & 1) === 0) {
              fireGrid.extinguishInRadius(this.tempVec.set(cx, bed[i], cz), 1.15, 0.25);
            }
          } else {
            wetness[i] = Math.max(0, wetness[i] - 0.08 * dt);
          }
        }
      }

      // Swap depth buffers
      patch.depth.set(nextDepth);
      patch.activeVolume = totalVol;

      // 4. Local buoyancy & flow push on dynamic bodies touching this patch
      if (totalVol > 0.05) {
        this.applyPatchBuoyancyAndWetness(patch, dt, materialState);
      }

      if (totalVol < 0.004) {
        patch.dryTime += dt;
        if (patch.dryTime > 12) {
          this.removePatch(pi);
        }
      } else {
        patch.dryTime = 0;
      }
    }
  }

  private applyPatchBuoyancyAndWetness(
    patch: WaterPatch,
    dt: number,
    materialState: MaterialStateRegistry
  ): void {
    const world = this.physics.world;
    if (!world) return;
    const cx = patch.originX + PATCH_SPAN * 0.5;
    const cz = patch.originZ + PATCH_SPAN * 0.5;
    const centerY = getTerrainHeight(cx, cz) + 1.2;

    const visited = new Set<number>();
    const shape = new RAPIER.Cuboid(this.buoyQueryHalf.x, this.buoyQueryHalf.y, this.buoyQueryHalf.z);
    world.intersectionsWithShape(
      { x: cx, y: centerY, z: cz },
      this.testQuat,
      shape,
      (collider) => {
        const entity = this.physics.getEntityByCollider(collider);
        if (!entity || entity.isFixed || visited.has(entity.id)) return true;
        visited.add(entity.id);
        this.interactBodyWithPatch(entity, dt, materialState);
        return visited.size < 20;
      },
      RAPIER.QueryFilterFlags.ONLY_DYNAMIC | RAPIER.QueryFilterFlags.EXCLUDE_SENSORS
    );
  }

  private interactBodyWithPatch(
    entity: SliceableEntity,
    dt: number,
    materialState: MaterialStateRegistry
  ): void {
    const pos = entity.currPos;
    const sample = this.sampleSurfaceAt(pos.x, pos.z);
    if (!sample || sample.depth < 0.015) return;

    const estRadius = Math.max(0.18, Math.cbrt(Math.max(0.005, entity.assembly.volume)) * 0.55);
    const bodyBottomY = pos.y - estRadius;
    if (bodyBottomY >= sample.surfaceY) return;

    // Submerged depth fraction [0..1]
    const subFrac = Math.max(0, Math.min(1, (sample.surfaceY - bodyBottomY) / Math.max(0.18, estRadius * 2)));
    const mass = getEntityMass(entity);

    // Wetness via material state
    materialState.addMoisture(entity, Math.min(0.16, 0.35 * subFrac * dt));

    // Gentle buoyant support (never over-excites heavy bodies, lifts light crates/wood)
    const density = entity.kind === 'wood' ? 0.72 : entity.kind === 'concrete' ? 2.1 : 5.0;
    const waterDensity = 1.18;
    const buoyMult = Math.min(1.38, (waterDensity / density) * 1.15);
    const upAccel = Math.min(14.5, 9.81 * buoyMult * subFrac);

    const lv = entity.body.linvel();
    const flowAccelX = (sample.vx - lv.x) * 3.8 * subFrac;
    const flowAccelZ = (sample.vz - lv.z) * 3.8 * subFrac;
    const verticalDamp = -lv.y * 2.6 * subFrac;

    this.tempForce.set(
      flowAccelX * mass * dt,
      Math.max(-2.5 * mass * dt, (upAccel + verticalDamp) * mass * dt),
      flowAccelZ * mass * dt
    );
    entity.body.applyImpulse(this.tempForce, true);
  }

  private updatePatchMesh(patch: WaterPatch): void {
    const show = this.enabled && patch.activeVolume > 0.002;
    patch.mesh.visible = show;
    if (!show) return;

    const gridN = PATCH_N + 1;
    const pos = patch.posAttr.array as Float32Array;
    const col = patch.colAttr.array as Float32Array;
    const intensityAlpha = 0.55 + 0.32 * this.effectIntensity;

    for (let vz = 0; vz < gridN; vz++) {
      const wz = patch.originZ + vz * CELL_SIZE;
      for (let vx = 0; vx < gridN; vx++) {
        const wx = patch.originX + vx * CELL_SIZE;
        const vIdx = vz * gridN + vx;

        // Average up to 4 neighboring cells around vertex
        let sumDepth = 0;
        let sumSurf = 0;
        let sumSpeed = 0;
        let maxWet = 0;
        let cnt = 0;
        let wetCnt = 0;

        for (let dz = -1; dz <= 0; dz++) {
          for (let dx = -1; dx <= 0; dx++) {
            const ix = vx + dx;
            const iz = vz + dz;
            if (ix < 0 || ix >= PATCH_N || iz < 0 || iz >= PATCH_N) continue;
            const ci = iz * PATCH_N + ix;
            if (patch.blocked[ci]) continue;
            cnt++;
            const d = patch.depth[ci];
            const b = patch.bed[ci];
            sumDepth += d;
            sumSurf += b + d;
            maxWet = Math.max(maxWet, patch.wetness[ci]);
            if (d > 0.002) {
              wetCnt++;
              sumSpeed += Math.hypot(patch.vx[ci], patch.vz[ci]);
            }
          }
        }

        const pBase = vIdx * 3;
        const cBase = vIdx * 4;
        const avgDepth = cnt > 0 ? sumDepth / cnt : 0;
        const groundY = getTerrainHeight(wx, wz);

        if (wetCnt > 0 && avgDepth > 0.0012) {
          const avgSurf = sumSurf / cnt;
          const avgSpeed = sumSpeed / wetCnt;
          const wave =
            this.quality !== 'low'
              ? Math.sin(this.simClock * 4.5 + wx * 1.4 + wz * 1.1) * Math.min(0.014, avgDepth * 0.14)
              : 0;
          pos[pBase] = wx;
          pos[pBase + 1] = Math.max(groundY + 0.018, avgSurf + 0.016) + wave;
          pos[pBase + 2] = wz;

          // Rich turquoise body -> white foam edge / high speed
          const depthT = Math.min(1, avgDepth / 0.24);
          const foam = Math.max(0, Math.min(1, (avgSpeed / 3.4) * 0.55 + (avgDepth < 0.028 ? (0.028 - avgDepth) / 0.028 * 0.45 : 0)));
          const r = THREE.MathUtils.lerp(0.16, 0.07, depthT) * (1 - foam) + 0.88 * foam;
          const g = THREE.MathUtils.lerp(0.68, 0.50, depthT) * (1 - foam) + 0.96 * foam;
          const bCol = THREE.MathUtils.lerp(0.84, 0.72, depthT) * (1 - foam) + 1.0 * foam;
          const a = Math.min(0.86, (0.28 + 0.56 * depthT + foam * 0.18) * intensityAlpha);

          col[cBase] = r;
          col[cBase + 1] = g;
          col[cBase + 2] = bCol;
          col[cBase + 3] = a;
        } else {
          // Depress below ground slightly and fade alpha to 0 so edge cuts smoothly
          pos[pBase] = wx;
          pos[pBase + 1] = groundY - 0.05;
          pos[pBase + 2] = wz;
          col[cBase] = 0.22;
          col[cBase + 1] = 0.58;
          col[cBase + 2] = 0.74;
          col[cBase + 3] = maxWet > 0.25 ? 0 : 0;
        }
      }
    }

    patch.posAttr.needsUpdate = true;
    patch.colAttr.needsUpdate = true;
    patch.geometry.computeVertexNormals();
  }
}
