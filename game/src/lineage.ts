import * as THREE from 'three';
import { PropMaterialKind } from './config';
import type { VisualAssembly } from './meshSlicer';
import type { EnvironmentMaterialTags, EntityScaleState } from './physics';
import type { ColliderDesc } from '@dimforge/rapier3d-compat';

export interface EntityRef {
  id: number;
  generation: number;
  epoch: number;
  timeline?: number;
}

export type LineageOrigin = 'authored' | 'formation' | 'earth' | 'ice' | 'fragment' | 'spawned' | 'sandbox' | 'fusion';
export type LineageEndReason = 'active' | 'slice' | 'fracture' | 'detach' | 'melt' | 'thaw' | 'burn' | 'repair' | 'reshape' | 'disintegrate' | 'removed';

export interface SupportNodeMeta {
  id: string;
  anchored: boolean;
  supportSets: string[][];
}

export interface LineageRecord {
  ref: EntityRef;
  rootId: number;
  parentId: number | null;
  childrenIds: number[];
  origin: LineageOrigin;
  reason: LineageEndReason;
  kind: PropMaterialKind;
  label?: string;
  surface: string;
  placementId?: string;
  supportNodeId?: string;
  supportNodeMeta?: SupportNodeMeta;
  isFixed: boolean;
  isFragment: boolean;
  phaseDeck?: boolean;
  baseMinY: number;
  environmentMaterial?: EnvironmentMaterialTags;
  assembly?: VisualAssembly;
  colliderDescs?: ColliderDesc[];
  originalPos: THREE.Vector3;
  originalQuat: THREE.Quaternion;
  lastIntactPos: THREE.Vector3;
  lastIntactQuat: THREE.Quaternion;
  volume: number;
  volumeShare: number;
  scale?: number;
  rootScale?: number;
  scaleState?: EntityScaleState;
  iceVolume?: number;
  terrainSource?: { x: number; z: number; radius: number; reclaimed?: boolean };
  earthStroke?: { end: THREE.Vector3; forward: THREE.Vector3; span: number; ground: THREE.Vector3;
    burialDepth: number; seamWith?: number; seamIds?: readonly number[] };
  fusionOwner?: number;
  fusionMembers?: readonly { id: number; offset: THREE.Vector3; rotation: THREE.Quaternion }[];
  alive: boolean;
  maxGeneration: number;
  repairedCount: number;
}

const MAX_RECORDS = 2200;

export class LineageRegistry {
  private records = new Map<number, LineageRecord>();
  private order: number[] = [];
  private epoch = 0;
  private pinnedIdsProvider?: () => Set<number>;

  public setPinnedIdsProvider(provider: (() => Set<number>) | undefined): void {
    this.pinnedIdsProvider = provider;
  }

  public reset(nextEpoch: number): void {
    this.records.clear();
    this.order.length = 0;
    this.epoch = nextEpoch;
  }

  public getEpoch(): number {
    return this.epoch;
  }

  public values(): IterableIterator<LineageRecord> {
    return this.records.values();
  }

  public forgetRoots(roots: ReadonlySet<number>): void {
    for (const [id, record] of this.records) {
      if (roots.has(record.rootId)) this.records.delete(id);
    }
    this.order = this.order.filter((id) => this.records.has(id));
  }

  public snapshot(): LineageRecord[] {
    return Array.from(this.records.values(), (record) => this.copyRecord(record));
  }

  public restore(records: LineageRecord[]): void {
    this.records = new Map(records.map((record) => [record.ref.id, this.copyRecord(record)]));
    this.order = records.map((record) => record.ref.id);
  }

  private copyRecord(record: LineageRecord): LineageRecord {
    return {
      ...record,
      ref: { ...record.ref },
      childrenIds: [...record.childrenIds],
      fusionMembers: record.fusionMembers?.map(({ id, offset, rotation }) => ({ id, offset: offset.clone(), rotation: rotation.clone() })),
      earthStroke: record.earthStroke && { ...record.earthStroke,
        seamIds: record.earthStroke.seamIds?.slice(),
        end: record.earthStroke.end.clone(), forward: record.earthStroke.forward.clone(), ground: record.earthStroke.ground.clone() },
      lastIntactPos: record.lastIntactPos.clone(),
      lastIntactQuat: record.lastIntactQuat.clone(),
      scaleState: record.scaleState ? { ...record.scaleState } : undefined,
    };
  }

  public registerSpawn(params: {
    id: number;
    generation: number;
    kind: PropMaterialKind;
    label?: string;
    surface: string;
    origin: LineageOrigin;
    pos: THREE.Vector3;
    quat: THREE.Quaternion;
    volume: number;
    isFixed?: boolean;
    isFragment?: boolean;
    baseMinY?: number;
    environmentMaterial?: EnvironmentMaterialTags;
    assembly?: VisualAssembly;
    placementId?: string;
    supportNodeId?: string;
    supportNodeMeta?: SupportNodeMeta;
    rootId?: number;
    parentId?: number | null;
    volumeShare?: number;
    iceVolume?: number;
  }): LineageRecord {
    const existing = this.records.get(params.id);
    if (existing) {
      existing.ref.generation = params.generation;
      existing.maxGeneration = Math.max(existing.maxGeneration, params.generation);
      existing.alive = true;
      existing.reason = 'active';
      if (params.assembly && !existing.assembly) existing.assembly = params.assembly;
      if (params.environmentMaterial) existing.environmentMaterial = params.environmentMaterial;
      if (params.supportNodeMeta && !existing.supportNodeMeta) {
        existing.supportNodeMeta = {
          id: params.supportNodeMeta.id,
          anchored: params.supportNodeMeta.anchored,
          supportSets: params.supportNodeMeta.supportSets.map((s) => [...s]),
        };
      }
      return existing;
    }

    const record: LineageRecord = {
      ref: { id: params.id, generation: params.generation, epoch: this.epoch },
      rootId: params.rootId ?? params.id,
      parentId: params.parentId ?? null,
      childrenIds: [],
      origin: params.origin,
      reason: 'active',
      kind: params.kind,
      label: params.label,
      surface: params.surface,
      placementId: params.placementId,
      supportNodeId: params.supportNodeId,
      supportNodeMeta: params.supportNodeMeta
        ? {
            id: params.supportNodeMeta.id,
            anchored: params.supportNodeMeta.anchored,
            supportSets: params.supportNodeMeta.supportSets.map((s) => [...s]),
          }
        : undefined,
      isFixed: params.isFixed ?? false,
      isFragment: params.isFragment ?? false,
      baseMinY: params.baseMinY ?? params.pos.y,
      environmentMaterial: params.environmentMaterial,
      assembly: params.assembly,
      originalPos: params.pos.clone(),
      originalQuat: params.quat.clone(),
      lastIntactPos: params.pos.clone(),
      lastIntactQuat: params.quat.clone(),
      volume: params.volume,
      volumeShare: params.volumeShare ?? 1,
      scale: 1,
      rootScale: 1,
      iceVolume: params.iceVolume,
      alive: true,
      maxGeneration: params.generation,
      repairedCount: 0,
    };

    this.records.set(params.id, record);
    this.order.push(params.id);
    if (record.parentId !== null) {
      const parent = this.records.get(record.parentId);
      if (parent && !parent.childrenIds.includes(params.id)) {
        parent.childrenIds.push(params.id);
      }
    }

    this.trimDeadHistory();
    return record;
  }

  public linkSplit(
    parentId: number,
    children: { id: number; volume: number }[],
    reason: 'slice' | 'fracture' | 'detach' | 'reshape',
    originalVolume?: number
  ): void {
    const parent = this.records.get(parentId);
    if (!parent) return;
    parent.reason = reason;
    parent.alive = false;

    const totalChildVol = children.reduce((acc, c) => acc + Math.max(1e-6, c.volume), 0);
    const shareVolume = Math.max(totalChildVol, originalVolume ?? 0);
    for (const c of children) {
      const childRec = this.records.get(c.id);
      if (!childRec) continue;
      childRec.rootId = parent.rootId;
      childRec.parentId = parentId;
      childRec.assembly = undefined;
      childRec.placementId = childRec.placementId ?? parent.placementId;
      childRec.surface = parent.surface;
      childRec.rootScale = (parent.rootScale ?? 1) * (parent.scale ?? 1);
      childRec.scale = 1;
      const frac = shareVolume > 1e-6 ? Math.max(0, c.volume) / shareVolume : 1 / Math.max(1, children.length);
      childRec.volumeShare = parent.volumeShare * frac;
      if (parent.iceVolume !== undefined && parent.iceVolume > 0) {
        childRec.iceVolume = parent.iceVolume * frac;
        childRec.origin = 'ice';
      }
      if (!parent.childrenIds.includes(c.id)) {
        parent.childrenIds.push(c.id);
      }
    }
  }

  public updateIntactPose(entityId: number, pos: THREE.Vector3, quat: THREE.Quaternion, scaleState?: EntityScaleState): void {
    const rec = this.records.get(entityId);
    if (!rec || !rec.alive) return;
    rec.lastIntactPos.copy(pos);
    rec.lastIntactQuat.copy(quat);
    if (scaleState) {
      rec.scaleState = scaleState;
      rec.scale = scaleState.scale;
    }
  }

  public markRemoved(entityId: number, reason: LineageEndReason = 'removed'): void {
    const rec = this.records.get(entityId);
    if (!rec) return;
    if (rec.alive) {
      rec.reason = reason;
      rec.alive = false;
    }
  }

  public markRevived(entityId: number, generation: number, reason: 'active' | 'repair' = 'active'): void {
    const rec = this.records.get(entityId);
    if (!rec) return;
    rec.alive = true;
    rec.reason = 'active';
    rec.ref.generation = generation;
    rec.maxGeneration = Math.max(rec.maxGeneration, generation);
    if (reason === 'repair') {
      rec.repairedCount++;
      rec.childrenIds.length = 0;
    }
  }

  public get(entityId: number): LineageRecord | undefined {
    return this.records.get(entityId);
  }

  public getRootRecord(entityId: number): LineageRecord | undefined {
    const rec = this.records.get(entityId);
    if (!rec) return undefined;
    return this.records.get(rec.rootId) ?? rec;
  }

  public collectLiveDescendants(rootId: number): number[] {
    const result: number[] = [];
    const seen = new Set<number>();
    const queue = [rootId];
    while (queue.length > 0) {
      const id = queue.shift()!;
      if (seen.has(id)) continue;
      seen.add(id);
      const rec = this.records.get(id);
      if (!rec) continue;
      if (rec.alive && id !== rootId) {
        result.push(id);
      }
      for (const cid of rec.childrenIds) {
        if (!seen.has(cid)) queue.push(cid);
      }
    }
    for (const rec of this.records.values()) {
      if (rec.alive && rec.rootId === rootId && rec.ref.id !== rootId && !seen.has(rec.ref.id)) {
        result.push(rec.ref.id);
      }
    }
    return result;
  }

  public setOrigin(entityId: number, origin: LineageOrigin, iceVolume?: number): void {
    const rec = this.records.get(entityId);
    if (!rec) return;
    rec.origin = origin;
    if (iceVolume !== undefined) {
      rec.iceVolume = iceVolume;
    }
  }

  public setScale(entityId: number, scale: number, scaleState?: EntityScaleState): void {
    const rec = this.records.get(entityId);
    if (!rec) return;
    rec.scale = scale;
    if (scaleState) rec.scaleState = scaleState;
  }

  public restoreAliveSet(aliveIds: Set<number>, childrenMap?: Map<number, number[]>): void {
    for (const [id, rec] of this.records.entries()) {
      rec.alive = aliveIds.has(id);
      if (rec.alive) rec.reason = 'active';
      if (childrenMap) {
        const list = childrenMap.get(id);
        rec.childrenIds = list ? [...list] : [];
      }
    }
  }

  private trimDeadHistory(): void {
    if (this.order.length <= MAX_RECORDS) return;
    const pinned = this.pinnedIdsProvider?.();
    const liveRoots = new Set<number>();
    for (const record of this.records.values()) {
      if (record.alive) liveRoots.add(record.rootId);
    }
    let guard = 0;
    while (this.order.length > MAX_RECORDS && guard < this.order.length) {
      const oldestId = this.order[guard];
      const rec = this.records.get(oldestId);
      const isRoot = rec && rec.rootId === oldestId &&
        (rec.origin === 'authored' || rec.origin === 'spawned' || rec.origin === 'sandbox' ||
          rec.fusionOwner !== undefined || !!rec.fusionMembers || liveRoots.has(oldestId));
      const isPinned = pinned?.has(oldestId) ?? false;
      if (rec && !rec.alive && !isRoot && !isPinned) {
        this.order.splice(guard, 1);
        this.records.delete(oldestId);
      } else {
        guard++;
      }
    }
  }
}
