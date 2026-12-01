import * as THREE from 'three';
import { LineageEndReason } from './lineage';
import { PhysicsRegistry, SliceableEntity } from './physics';

export interface MaterialStateSnapshotItem {
  entityId: number;
  heat: number;
  moisture: number;
  fuel: number;
  char: number;
  charge: number;
  burning: boolean;
  burnDamageAccum: number;
  nextDamageStep: number;
  iceVolume?: number;
}

export interface EntityMaterialState {
  entityId: number;
  heat: number;
  moisture: number;
  fuel: number;
  char: number;
  charge: number;
  burning: boolean;
  burnDamageAccum: number;
  nextDamageStep: number;
  iceVolume?: number;
  lastAppliedSig: number;
  clonedMaterials?: {
    mat: THREE.MeshStandardMaterial;
    baseColor: THREE.Color;
    baseRoughness: number;
    baseEmissive: THREE.Color;
    baseEmissiveIntensity: number;
  }[];
}

export interface MaterialStepEvent {
  kind: 'ignite' | 'extinguish' | 'steam' | 'collapse' | 'melt' | 'burn_remnant';
  position: THREE.Vector3;
  entityId: number;
  volume?: number;
  collapsePositions?: THREE.Vector3[];
}

const CHAR_COLOR = new THREE.Color(0x1f1916);
const SCORCH_COLOR = new THREE.Color(0x3a3531);
const EMBER_COLOR = new THREE.Color(0xff5214);
const METAL_GLOW_COLOR = new THREE.Color(0xff6b22);
const CHARGE_GLOW_COLOR = new THREE.Color(0x7fb4ff);

export class MaterialStateRegistry {
  private states = new Map<number, EntityMaterialState>();
  private activeIds = new Set<number>();
  private physics: PhysicsRegistry;
  private unsubRemove: () => void;
  private unsubSplit: () => void;

  constructor(physics: PhysicsRegistry) {
    this.physics = physics;
    this.unsubRemove = physics.addEntityRemovedListener((id, reason) => this.handleRemoved(id, reason));
    this.unsubSplit = physics.addEntitySplitListener((parent, children, reason) =>
      this.handleSplit(parent, children, reason)
    );
  }

  public dispose(): void {
    this.unsubRemove();
    this.unsubSplit();
    this.reset();
  }

  public reset(): void {
    for (const st of this.states.values()) {
      if (st.clonedMaterials) {
        for (const item of st.clonedMaterials) item.mat.dispose();
      }
    }
    this.states.clear();
    this.activeIds.clear();
  }

  public exportSnapshot(): MaterialStateSnapshotItem[] {
    const out: MaterialStateSnapshotItem[] = [];
    for (const id of this.activeIds) {
      const st = this.states.get(id);
      if (!st) continue;
      out.push({
        entityId: st.entityId,
        heat: st.heat,
        moisture: st.moisture,
        fuel: st.fuel,
        char: st.char,
        charge: st.charge,
        burning: st.burning,
        burnDamageAccum: st.burnDamageAccum,
        nextDamageStep: st.nextDamageStep,
        iceVolume: st.iceVolume,
      });
    }
    return out;
  }

  public restoreSnapshot(items: MaterialStateSnapshotItem[]): void {
    const targetMap = new Map<number, MaterialStateSnapshotItem>();
    for (const item of items) targetMap.set(item.entityId, item);

    for (const [id, st] of Array.from(this.states.entries())) {
      const next = targetMap.get(id);
      if (!next) {
        if (st.clonedMaterials) {
          for (const entry of st.clonedMaterials) {
            entry.mat.color.copy(entry.baseColor);
            entry.mat.roughness = entry.baseRoughness;
            entry.mat.emissive.copy(entry.baseEmissive);
            entry.mat.emissiveIntensity = entry.baseEmissiveIntensity;
            entry.mat.dispose();
          }
        }
        this.states.delete(id);
        this.activeIds.delete(id);
      }
    }

    for (const item of items) this.restoreEntitySnapshot(item);
  }

  public restoreEntitySnapshot(item: MaterialStateSnapshotItem): void {
    const entity = this.physics.entities.get(item.entityId);
    if (!entity) return;
    const state = this.getOrCreate(entity);
    Object.assign(state, item);
    state.lastAppliedSig = -1;
    this.activeIds.add(item.entityId);
    this.syncVisualTint(entity, state);
  }

  public getState(entityId: number): EntityMaterialState | undefined {
    return this.states.get(entityId);
  }

  public getActiveStates(): IterableIterator<number> {
    return this.activeIds.values();
  }

  private defaultFuelFor(entity: SliceableEntity): number {
    const surface = entity.environmentMaterial?.surface ?? (entity.kind === 'concrete' ? 'stone' : entity.kind);
    if (surface === 'wood') return 1.0;
    if (surface === 'tile') return 0.25;
    return 0;
  }

  private ignitionThreshold(entity: SliceableEntity): number {
    if (entity.assembly.isTreeLike) return 0.48;
    const surface = entity.environmentMaterial?.surface;
    return surface === 'tile' ? 0.78 : 0.65;
  }

  private getOrCreate(entity: SliceableEntity): EntityMaterialState {
    let st = this.states.get(entity.id);
    if (!st) {
      const rec = this.physics.lineage.get(entity.id);
      st = {
        entityId: entity.id,
        heat: 0,
        moisture: 0,
        fuel: this.defaultFuelFor(entity),
        char: 0,
        charge: 0,
        burning: false,
        burnDamageAccum: 0,
        nextDamageStep: 0.22,
        iceVolume: rec?.iceVolume,
        lastAppliedSig: -1,
      };
      this.states.set(entity.id, st);
    }
    return st;
  }

  public registerIce(entity: SliceableEntity, volume: number): void {
    const st = this.getOrCreate(entity);
    st.fuel = 0;
    st.moisture = 0.4;
    st.iceVolume = volume;
    this.activeIds.add(entity.id);
  }

  public addHeat(
    entity: SliceableEntity,
    heatAmount: number,
    outEvents?: MaterialStepEvent[]
  ): EntityMaterialState {
    const st = this.getOrCreate(entity);
    if (entity.temporallyFrozen) return st;
    if (heatAmount <= 0) return st;

    const surface = entity.environmentMaterial?.surface ?? (entity.kind === 'concrete' ? 'stone' : entity.kind);
    const conductivity = entity.environmentMaterial?.conductivity ?? 0.2;

    if (st.moisture > 0.01) {
      const absorbed = Math.min(st.moisture, heatAmount * 0.75);
      st.moisture = Math.max(0, st.moisture - absorbed);
      heatAmount = Math.max(0, heatAmount - absorbed * 0.85);
      if (absorbed > 0.04 && outEvents && outEvents.length < 16) {
        outEvents.push({
          kind: 'steam',
          position: entity.currPos.clone(),
          entityId: entity.id,
        });
      }
    }

    const gainScale = surface === 'metal' ? 0.85 + conductivity * 0.4 : surface === 'ice' ? 1.15 : 1.0;
    st.heat = Math.min(1.4, st.heat + heatAmount * gainScale);

    if (surface === 'stone' || surface === 'plaster') {
      st.char = Math.min(0.65, st.char + heatAmount * 0.22);
    } else if (surface === 'wood' || surface === 'tile') {
      st.char = Math.min(1.0, st.char + heatAmount * 0.14);
      if (
        !st.burning &&
        st.fuel > 0.05 &&
        st.moisture < 0.28 &&
        st.heat >= this.ignitionThreshold(entity)
      ) {
        st.burning = true;
        outEvents?.push({
          kind: 'ignite',
          position: entity.currPos.clone(),
          entityId: entity.id,
        });
      }
    }

    this.activeIds.add(entity.id);
    this.syncVisualTint(entity, st);
    return st;
  }

  public addMoisture(
    entity: SliceableEntity,
    amount: number,
    outEvents?: MaterialStepEvent[]
  ): EntityMaterialState {
    const st = this.getOrCreate(entity);
    if (entity.temporallyFrozen) return st;
    if (amount <= 0) return st;

    const surface = entity.environmentMaterial?.surface ?? (entity.kind === 'concrete' ? 'stone' : entity.kind);
    const resp = entity.environmentMaterial?.wetnessResponse ?? 0.65;
    if (st.heat > 0.18 && outEvents && outEvents.length < 16) {
      outEvents.push({
        kind: 'steam',
        position: entity.currPos.clone(),
        entityId: entity.id,
      });
    }

    st.heat = Math.max(0, st.heat - amount * 0.85);
    st.moisture = THREE.MathUtils.clamp(
      st.moisture + amount * (surface === 'metal' ? 0.5 : resp + 0.3),
      0,
      1
    );
    if (st.burning && (st.moisture >= 0.24 || st.heat < 0.30)) {
      st.burning = false;
      outEvents?.push({
        kind: 'extinguish',
        position: entity.currPos.clone(),
        entityId: entity.id,
      });
    }

    this.activeIds.add(entity.id);
    this.syncVisualTint(entity, st);
    return st;
  }

  public extinguishEntity(entity: SliceableEntity, moistureBoost = 0.25): boolean {
    if (entity.temporallyFrozen) return false;
    const st = this.states.get(entity.id);
    if (!st) return false;
    const wasBurning = st.burning || st.heat > 0.2;
    st.burning = false;
    st.heat = Math.min(st.heat, 0.12);
    st.moisture = Math.min(1, st.moisture + moistureBoost);
    this.activeIds.add(entity.id);
    this.syncVisualTint(entity, st);
    return wasBurning;
  }

  public addCharge(
    entity: SliceableEntity,
    chargeAmount: number,
    heatAmount = 0,
    outEvents?: MaterialStepEvent[]
  ): EntityMaterialState {
    const st = this.getOrCreate(entity);
    if (entity.temporallyFrozen) return st;
    if (chargeAmount > 0) {
      const surface = entity.environmentMaterial?.surface ?? (entity.kind === 'concrete' ? 'stone' : entity.kind);
      const cond = surface === 'metal' ? 1.15 : surface === 'ice' ? 0.85 : 0.72 + st.moisture * 0.45;
      st.charge = Math.min(1.5, st.charge + chargeAmount * cond);
      this.activeIds.add(entity.id);
    }
    if (heatAmount > 0) {
      this.addHeat(entity, heatAmount, outEvents);
    } else {
      this.syncVisualTint(entity, st);
    }
    return st;
  }

  public dischargeEntity(entity: SliceableEntity): number {
    if (entity.temporallyFrozen) return 0;
    const st = this.states.get(entity.id);
    if (!st || st.charge <= 0.01) return 0;
    const released = st.charge;
    st.charge = 0;
    this.syncVisualTint(entity, st);
    return released;
  }

  public clearStateForRepair(entity: SliceableEntity): boolean {
    const st = this.states.get(entity.id);
    if (!st) return false;
    const hadDamage = st.burning || st.char > 0.01 || st.heat > 0.05 || st.moisture > 0.05 || st.charge > 0.05;
    st.burning = false;
    st.heat = 0;
    st.moisture = 0;
    st.char = 0;
    st.charge = 0;
    st.fuel = this.defaultFuelFor(entity);
    st.burnDamageAccum = 0;
    st.nextDamageStep = 0.22;
    this.syncVisualTint(entity, st);
    if (st.clonedMaterials) {
      for (const item of st.clonedMaterials) {
        item.mat.color.copy(item.baseColor);
        item.mat.roughness = item.baseRoughness;
        item.mat.emissive.copy(item.baseEmissive);
        item.mat.emissiveIntensity = item.baseEmissiveIntensity;
      }
      st.lastAppliedSig = 0;
    }
    this.activeIds.delete(entity.id);
    return hadDamage;
  }

  public step(worldDt: number): MaterialStepEvent[] {
    const events: MaterialStepEvent[] = [];
    if (worldDt <= 0 || this.activeIds.size === 0) return events;

    const toProcess = Array.from(this.activeIds);
    for (const id of toProcess) {
      const entity = this.physics.entities.get(id);
      const st = this.states.get(id);
      if (!entity || !st) {
        this.activeIds.delete(id);
        this.states.delete(id);
        continue;
      }

      if (entity.temporallyFrozen) continue;
      const surface = entity.environmentMaterial?.surface ?? (entity.kind === 'concrete' ? 'stone' : entity.kind);
      const isIce = surface === 'ice';

      if (st.burning) {
        const drainRate = entity.assembly.isTreeLike ? 0.085 : 0.11;
        st.fuel = Math.max(0, st.fuel - drainRate * worldDt);
        st.heat = Math.min(1.25, st.heat + (0.20 - st.moisture * 0.35) * worldDt);
        st.char = Math.min(1.0, st.char + 0.14 * worldDt);
        st.moisture = Math.max(0, st.moisture - 0.35 * worldDt);
        st.burnDamageAccum += 0.16 * worldDt;

        if (st.burnDamageAccum >= st.nextDamageStep) {
          st.nextDamageStep += 0.22;
          const dmgRes = this.physics.applyEnvironmentalDamage(
            entity,
            entity.currPos,
            0.26,
            {
              allowDetach: true,
              wakeVel: new THREE.Vector3(0, -0.35, 0),
              impactGeneration: entity.impactGeneration,
            }
          );
          if (dmgRes.detached && dmgRes.collapsePositions.length > 0) {
            events.push({
              kind: 'collapse',
              position: entity.currPos.clone(),
              entityId: id,
              collapsePositions: dmgRes.collapsePositions,
            });
          }
          // Re-check existence if detached converted entity
          if (!this.physics.entities.has(id)) {
            continue;
          }
        }

        if (st.fuel <= 0.01 || st.heat < 0.30 || st.moisture >= 0.35) {
          st.burning = false;
          events.push({
            kind: 'extinguish',
            position: entity.currPos.clone(),
            entityId: id,
          });
          // Small dry wooden fragments that exhaust all fuel vanish cleanly after leaving embers
          if (st.fuel <= 0.01 && entity.isFragment && entity.assembly.volume < 0.22 && surface === 'wood') {
            events.push({
              kind: 'burn_remnant',
              position: entity.currPos.clone(),
              entityId: id,
            });
            this.physics.removeSliceable(entity, 'burn');
            continue;
          }
        }
      } else {
        const cooling = (surface === 'metal' ? 0.20 : 0.12) + st.moisture * 0.24;
        st.heat = Math.max(0, st.heat - cooling * worldDt);
        const evap = 0.032 + st.heat * 0.18;
        st.moisture = Math.max(0, st.moisture - evap * worldDt);
      }

      if (st.charge > 0) {
        const leak = (surface === 'metal' ? 0.22 : 0.34) + st.moisture * 0.28;
        st.charge = Math.max(0, st.charge - leak * worldDt);
      }

      if (isIce && st.heat > 0.25 && st.iceVolume !== undefined) {
        const prevVol = st.iceVolume;
        const meltFrac = THREE.MathUtils.clamp((st.heat - 0.25) * 0.42 * worldDt, 0, 1);
        const melted = prevVol * meltFrac;
        st.iceVolume = Math.max(0, prevVol - melted);
        const rec = this.physics.lineage.get(id);
        if (st.iceVolume <= 0.04) {
          st.iceVolume = 0;
          if (rec) rec.iceVolume = 0;
          events.push({
            kind: 'melt',
            position: entity.currPos.clone(),
            entityId: id,
            volume: prevVol,
          });
          this.physics.removeSliceable(entity, 'melt');
          continue;
        } else if (melted > 0.0001) {
          if (rec) rec.iceVolume = st.iceVolume;
          events.push({
            kind: 'melt',
            position: entity.currPos.clone(),
            entityId: id,
            volume: melted,
          });
        }
      }

      this.syncVisualTint(entity, st);

      if (!st.burning && st.heat <= 0.005 && st.moisture <= 0.005 && st.char <= 0.005 && st.charge <= 0.005 && !isIce) {
        st.heat = 0;
        st.moisture = 0;
        st.charge = 0;
        this.activeIds.delete(id);
      }
    }

    return events;
  }

  private ensureClonedMaterials(entity: SliceableEntity, st: EntityMaterialState): void {
    if (st.clonedMaterials) return;
    entity.releaseRenderInstance?.();
    const list: NonNullable<EntityMaterialState['clonedMaterials']> = [];
    const clonedMap = new Map<THREE.Material, THREE.MeshStandardMaterial>();

    entity.mesh.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      const nextMats = mats.map((m) => {
        if (!(m instanceof THREE.MeshStandardMaterial)) return m;
        let cloned = clonedMap.get(m);
        if (!cloned) {
          cloned = m.clone();
          clonedMap.set(m, cloned);
          list.push({
            mat: cloned,
            baseColor: m.color.clone(),
            baseRoughness: m.roughness,
            baseEmissive: m.emissive.clone(),
            baseEmissiveIntensity: m.emissiveIntensity,
          });
        }
        return cloned;
      });
      obj.material = Array.isArray(obj.material) ? nextMats : nextMats[0];
    });
    st.clonedMaterials = list;
  }

  private syncVisualTint(entity: SliceableEntity, st: EntityMaterialState): void {
    const needsTint = st.char > 0.015 || st.heat > 0.05 || st.moisture > 0.04 || st.charge > 0.06;
    if (!needsTint && !st.clonedMaterials) return;

    const sig =
      Math.round(st.char * 40) * 100000 +
      Math.round(st.heat * 30) * 1000 +
      Math.round(st.moisture * 40) * 20 +
      Math.round(st.charge * 20) +
      (st.burning ? 10000000 : 0);
    if (sig === st.lastAppliedSig) return;
    st.lastAppliedSig = sig;

    this.ensureClonedMaterials(entity, st);
    const list = st.clonedMaterials;
    if (!list) return;

    const surface = entity.environmentMaterial?.surface ?? (entity.kind === 'concrete' ? 'stone' : entity.kind);
    const scorchTarget = surface === 'wood' || surface === 'tile' ? CHAR_COLOR : SCORCH_COLOR;
    const glowColor = surface === 'metal' ? METAL_GLOW_COLOR : EMBER_COLOR;
    const chargeGlow = Math.min(0.65, st.charge * (surface === 'metal' ? 0.55 : 0.36));

    for (const entry of list) {
      entry.mat.color.copy(entry.baseColor);
      if (st.char > 0.01) {
        entry.mat.color.lerp(scorchTarget, THREE.MathUtils.clamp(st.char * 0.85, 0, 0.85));
      }
      if (st.moisture > 0.02) {
        entry.mat.color.multiplyScalar(1 - st.moisture * 0.30);
      }
      entry.mat.roughness = THREE.MathUtils.clamp(
        entry.baseRoughness + st.char * 0.14 - st.moisture * 0.34,
        0.14,
        1.0
      );

      const glowStrength = st.burning
        ? 0.45 + Math.min(0.45, st.heat * 0.35)
        : Math.max(0, (st.heat - 0.35) * (surface === 'metal' ? 0.55 : 0.25));
      if (glowStrength > 0.02) {
        entry.mat.emissive.copy(entry.baseEmissive).lerp(glowColor, Math.min(1, glowStrength));
        if (chargeGlow > 0.03) {
          entry.mat.emissive.lerp(CHARGE_GLOW_COLOR, Math.min(0.65, chargeGlow));
        }
        entry.mat.emissiveIntensity = Math.max(entry.baseEmissiveIntensity, glowStrength, chargeGlow * 0.9);
      } else if (chargeGlow > 0.03) {
        entry.mat.emissive.copy(entry.baseEmissive).lerp(CHARGE_GLOW_COLOR, Math.min(0.85, chargeGlow));
        entry.mat.emissiveIntensity = Math.max(entry.baseEmissiveIntensity, chargeGlow * 0.85);
      } else {
        entry.mat.emissive.copy(entry.baseEmissive);
        entry.mat.emissiveIntensity = entry.baseEmissiveIntensity;
      }
    }
  }

  private readonly splitStates = new WeakMap<SliceableEntity, EntityMaterialState>();

  private handleRemoved(entityId: number, _reason: LineageEndReason): void {
    const st = this.states.get(entityId);
    const parent = this.physics.entities.get(entityId);
    if (st && parent && (_reason === 'fracture' || _reason === 'slice' || _reason === 'detach' || _reason === 'reshape')) {
      this.splitStates.set(parent, st);
    }
    if (st?.clonedMaterials) {
      for (const item of st.clonedMaterials) {
        item.mat.dispose();
      }
    }
    this.states.delete(entityId);
    this.activeIds.delete(entityId);
  }

  private handleSplit(
    parent: SliceableEntity,
    children: SliceableEntity[],
    _reason: 'slice' | 'fracture' | 'detach' | 'reshape'
  ): void {
    const parentState = this.splitStates.get(parent) ?? this.states.get(parent.id);
    this.splitStates.delete(parent);
    if (!parentState) return;

    const totalChildVol = children.reduce((acc, c) => acc + Math.max(1e-6, c.assembly.volume), 0);
    for (const child of children) {
      const frac =
        totalChildVol > 1e-6
          ? Math.max(0, child.assembly.volume) / totalChildVol
          : 1 / Math.max(1, children.length);
      const st: EntityMaterialState = {
        entityId: child.id,
        heat: parentState.heat,
        moisture: parentState.moisture,
        fuel: parentState.fuel,
        char: parentState.char,
        charge: parentState.charge * 0.75,
        burning: parentState.burning,
        burnDamageAccum: parentState.burnDamageAccum * 0.5,
        nextDamageStep: 0.22,
        iceVolume:
          parentState.iceVolume !== undefined ? parentState.iceVolume * frac : undefined,
        lastAppliedSig: -1,
      };
      this.states.set(child.id, st);
      if (st.heat > 0.01 || st.moisture > 0.01 || st.char > 0.01 || st.charge > 0.01 || st.burning || st.iceVolume !== undefined) {
        this.activeIds.add(child.id);
        this.syncVisualTint(child, st);
      }
    }
  }
}
