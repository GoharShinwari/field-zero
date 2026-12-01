import * as THREE from 'three';
import type { ActorKey, DamageSource } from './actorInteractions';
import { AudioEngine } from './audio';
import { ElementalPoseInput } from './character';
import { FireSettings } from './config';
import { EffectsManager } from './effects';
import { FireEffects } from './fireEffects';
import {
  applyBoundedImpulse,
  queryConeCandidates,
  querySphereCandidates,
  sweepRayFirstSolid,
} from './forces';
import { MaterialStateRegistry } from './materialState';
import { PhysicsRegistry } from './physics';
import { PlayerController } from './player';
import {
  getSquareWeight,
  getTerrainHeight,
  isBuildingFootprintProtected,
  terrainSurfaceAt,
  waterAt,
} from './terrain';
import { WORLD_BOUNDS } from './worldLayout';

export interface FireCell {
  key: string;
  ix: number;
  iz: number;
  x: number;
  y: number;
  z: number;
  heat: number;
  fuel: number;
  moisture: number;
  burning: boolean;
  anchorX: number;
  anchorZ: number;
  maxRadius: number;
}

export class FireGrid {
  private cells = new Map<string, FireCell>();
  private spreadTimer = 0;
  private maxCells = 96;

  public reset(): void {
    this.cells.clear();
    this.spreadTimer = 0;
  }

  public getCellCount(): number {
    return this.cells.size;
  }

  public getBurningCount(): number {
    let n = 0;
    for (const c of this.cells.values()) if (c.burning) n++;
    return n;
  }

  public getCells(): IterableIterator<FireCell> {
    return this.cells.values();
  }

  public burningCellAt(position: THREE.Vector3): FireCell | undefined {
    if (this.cells.size === 0) return;
    const cell = this.cells.get(`${Math.round(position.x / 2)},${Math.round(position.z / 2)}`);
    return cell?.burning && Math.abs(position.y - cell.y) < 2.3 ? cell : undefined;
  }

  public exportSnapshot(): { cells: FireCell[]; spreadTimer: number } {
    return { cells: Array.from(this.cells.values(), (cell) => ({ ...cell })), spreadTimer: this.spreadTimer };
  }

  public restoreSnapshot(snapshot: ReturnType<FireGrid['exportSnapshot']>): void {
    this.cells.clear();
    this.spreadTimer = snapshot.spreadTimer;
    for (const c of snapshot.cells) {
      this.cells.set(c.key, { ...c });
    }
  }

  private cellFuelAt(x: number, z: number): number {
    if (Math.abs(x) > WORLD_BOUNDS.innerEdge || Math.abs(z) > WORLD_BOUNDS.innerEdge) return 0;
    if (waterAt(x, z)) return 0;
    if (getSquareWeight(x, z) > 0.35) return 0;
    if (isBuildingFootprintProtected(x, z)) return 0;
    const surf = terrainSurfaceAt(x, z);
    if (!surf) return 0;
    if (surf.material === 'stone') return 0;
    return surf.material === 'grass' ? 0.85 : 0.35;
  }

  public addHeatAt(
    wx: number,
    wz: number,
    heat: number,
    anchorX: number,
    anchorZ: number,
    maxRadius: number
  ): boolean {
    const ix = Math.round(wx / 2);
    const iz = Math.round(wz / 2);
    const key = `${ix},${iz}`;
    let cell = this.cells.get(key);
    if (!cell) {
      if (this.cells.size >= this.maxCells) return false;
      const cx = ix * 2;
      const cz = iz * 2;
      const fuel = this.cellFuelAt(cx, cz);
      if (fuel <= 0.05) return false;
      cell = {
        key,
        ix,
        iz,
        x: cx,
        y: getTerrainHeight(cx, cz),
        z: cz,
        heat: 0,
        fuel,
        moisture: 0,
        burning: false,
        anchorX,
        anchorZ,
        maxRadius,
      };
      this.cells.set(key, cell);
    }

    if (cell.moisture > 0.02) {
      const absorbed = Math.min(cell.moisture, heat * 0.7);
      cell.moisture -= absorbed;
      heat -= absorbed * 0.8;
    }
    cell.heat = Math.min(1.2, cell.heat + Math.max(0, heat));
    if (!cell.burning && cell.fuel > 0.05 && cell.moisture < 0.25 && cell.heat >= 0.45) {
      cell.burning = true;
      return true;
    }
    return false;
  }

  public extinguishInRadius(center: THREE.Vector3, radius: number, moistureGain = 0.55): number {
    let extinguished = 0;
    const r2 = radius * radius;
    for (const cell of this.cells.values()) {
      const dx = cell.x - center.x;
      const dz = cell.z - center.z;
      if (dx * dx + dz * dz <= r2) {
        if (cell.burning) extinguished++;
        cell.burning = false;
        cell.heat = Math.min(cell.heat, 0.1);
        cell.moisture = Math.min(1, cell.moisture + moistureGain);
      }
    }
    return extinguished;
  }

  public step(
    worldDt: number,
    spreadEnabled: boolean,
    wind: THREE.Vector3,
    materialState: MaterialStateRegistry,
    physics: PhysicsRegistry,
    fireFx: FireEffects,
    blue: boolean,
    intensity: number
  ): void {
    if (worldDt <= 0 || this.cells.size === 0) return;
    this.spreadTimer += worldDt;
    const doSpread = spreadEnabled && this.spreadTimer >= 0.34;
    if (doSpread) this.spreadTimer = 0;
    let newIgnitions = 0;

    for (const [key, cell] of Array.from(this.cells.entries())) {
      cell.y = getTerrainHeight(cell.x, cell.z);
      if (waterAt(cell.x, cell.z)) {
        cell.burning = false;
        cell.heat = 0;
      }

      if (cell.burning) {
        cell.fuel = Math.max(0, cell.fuel - 0.115 * worldDt);
        cell.heat = Math.min(1.15, cell.heat + 0.14 * worldDt);
        cell.moisture = Math.max(0, cell.moisture - 0.3 * worldDt);

        if (Math.random() < worldDt * 7.5) {
          fireFx.spawnFlame(
            new THREE.Vector3(
              cell.x + (Math.random() - 0.5) * 1.4,
              cell.y + 0.16,
              cell.z + (Math.random() - 0.5) * 1.4
            ),
            new THREE.Vector3(wind.x * 0.6, 1.4 + Math.random() * 1.6, wind.z * 0.6),
            blue,
            0.35 + Math.random() * 0.2,
            Math.random() < 0.25 ? 'ember' : 'flame',
            intensity
          );
        }
        if (Math.random() < worldDt * 2.2) {
          fireFx.spawnSmoke(
            new THREE.Vector3(cell.x, cell.y + 0.45, cell.z),
            new THREE.Vector3(wind.x * 0.5, 1.1, wind.z * 0.5),
            0.85,
            false,
            intensity
          );
        }

        if (doSpread) {
          // Heat nearby sliceable entities over this burning ground cell
          for (const ent of physics.entities.values()) {
            const dx = ent.currPos.x - cell.x;
            const dz = ent.currPos.z - cell.z;
            const dy = ent.currPos.y - cell.y;
            if (dx * dx + dz * dz < 2.2 * 2.2 && Math.abs(dy) < 2.4) {
              materialState.addHeat(ent, 0.24);
            }
          }

          if (newIgnitions < 3 && this.cells.size < this.maxCells) {
            const dirs: [number, number][] = [
              [2, 0],
              [-2, 0],
              [0, 2],
              [0, -2],
            ];
            for (const [ox, oz] of dirs) {
              if (newIgnitions >= 3) break;
              const nx = cell.x + ox;
              const nz = cell.z + oz;
              if (Math.hypot(nx - cell.anchorX, nz - cell.anchorZ) > cell.maxRadius) continue;
              const ny = getTerrainHeight(nx, nz);
              const upslope = ny > cell.y ? 1.25 : 0.95;
              const windAlign = Math.max(0, (ox * wind.x + oz * wind.z) * 0.15);
              if (this.addHeatAt(nx, nz, (0.28 + windAlign) * upslope, cell.anchorX, cell.anchorZ, cell.maxRadius)) {
                newIgnitions++;
              }
            }
          }
        }

        if (cell.fuel <= 0.01 || cell.heat < 0.3 || cell.moisture >= 0.3) {
          cell.burning = false;
        }
      } else {
        cell.heat = Math.max(0, cell.heat - 0.16 * worldDt);
        cell.moisture = Math.max(0, cell.moisture - 0.04 * worldDt);
        if (cell.heat <= 0.01 && cell.moisture <= 0.01) {
          this.cells.delete(key);
        }
      }
    }
  }
}

interface FlamePacket {
  pos: THREE.Vector3;
  dir: THREE.Vector3;
  speed: number;
  traveled: number;
  maxRange: number;
  radius: number;
  hitIds: Set<number>;
}

interface FireWave {
  origin: THREE.Vector3;
  dir: THREE.Vector3;
  right: THREE.Vector3;
  width: number;
  traveled: number;
  maxRange: number;
  speed: number;
  hitIds: Set<number | ActorKey>;
}

interface SweepArcState {
  elapsed: number;
  duration: number;
  origin: THREE.Vector3;
  forward: THREE.Vector3;
  right: THREE.Vector3;
  hitIds: Set<number | ActorKey>;
}

export interface FireHudSnapshot {
  phase: string;
  formLabel: string;
  channeling: boolean;
  streaming: boolean;
  chargingWave: boolean;
  waveCharge: number;
  burningEntities: number;
  burningCells: number;
  blueFlame: boolean;
  reticleLabel: string;
  reticleTone: 'ready' | 'locked' | 'blocked';
  reticleSub: string;
  feedback?: { message: string; untilMs: number };
}

const UP = new THREE.Vector3(0, 1, 0);
const FIRE_FORMS = ['Fire Whip', 'Fire Wall', 'Fire Jets', 'Fire Ring', 'Fire Breath'] as const;

export class FireBendingController {
  public power?: import('./combatRules').PowerGate;
  private readonly damageSource: DamageSource = { kind: 'heat', faction: 'player', technique: 'fire' };
  private physics: PhysicsRegistry;
  private player: PlayerController;
  private materialState: MaterialStateRegistry;
  public readonly fireGrid: FireGrid;
  private audio: AudioEngine;
  private getFireEffects: () => FireEffects;

  private settings: FireSettings = {
    heatOutput: 1.0,
    spreadEnabled: true,
    spreadRadius: 15,
    waveRange: 30,
    blueFlame: false,
    effectIntensity: 0.9,
  };

  private packets: FlamePacket[] = [];
  private waves: FireWave[] = [];
  private activeSweep: SweepArcState | null = null;

  private lmbDownMs = -1;
  private lmbHeld = false;
  private streaming = false;
  private chargingWave = false;
  private waveChargeSec = 0;
  private form = 0;
  private channel = false;
  private channelTime = 0;
  private nextHeat = 0;
  private channelEnergy = 1;
  private wallOrigin?: THREE.Vector3;
  private wallSide = new THREE.Vector3();
  private readonly flamePath: THREE.Vector3[] = [];
  private ribbonWidth = .24;

  private lastAction: ElementalPoseInput['action'] = 'idle';
  private actionAge = 10;
  public feedback?: { message: string; untilMs: number };

  private camOrigin = new THREE.Vector3();
  private camDir = new THREE.Vector3();
  private eyePos = new THREE.Vector3();
  private castOrigin = new THREE.Vector3();

  constructor(
    physics: PhysicsRegistry,
    player: PlayerController,
    materialState: MaterialStateRegistry,
    fireGrid: FireGrid,
    _effects: EffectsManager,
    audio: AudioEngine,
    getFireEffects: () => FireEffects
  ) {
    this.physics = physics;
    this.player = player;
    this.materialState = materialState;
    this.fireGrid = fireGrid;
    this.audio = audio;
    this.getFireEffects = getFireEffects;
  }

  public configure(settings: FireSettings): void {
    this.settings = { ...settings };
  }

  public showFeedback(message: string, durationMs = 1000): void {
    this.feedback = { message, untilMs: performance.now() + durationMs };
  }

  public suspend(): void {
    this.lmbHeld = false;
    this.lmbDownMs = -1;
    this.streaming = false;
    this.chargingWave = false;
    this.waveChargeSec = 0;
    this.channel = false;
    this.flamePath.length = 0;
    this.getFireEffects().setFlameRibbon([], 0, 0, false, true);
    this.audio.setFireLoop(0, 0);
  }

  public reset(): void {
    this.suspend();
    this.packets.length = 0;
    this.waves.length = 0;
    this.activeSweep = null;
    this.lastAction = 'idle';
    this.actionAge = 10;
    this.feedback = undefined;
    this.player.setElementalPose(undefined);
    this.getFireEffects().clear();
  }

  public onKeyDownQ(_nowMs: number, repeat: boolean): void {
    if (repeat) return;
    this.chargingWave = true;
    this.waveChargeSec = 0;
  }

  public onKeyUpQ(_nowMs: number, playing: boolean): void {
    if (!playing || !this.chargingWave) {
      this.chargingWave = false;
      this.waveChargeSec = 0;
      return;
    }
    this.launchFireWave();
    this.chargingWave = false;
    this.waveChargeSec = 0;
  }

  public onKeyDownX(repeat: boolean): void {
    if (repeat) return;
    this.extinguishTargeted();
  }

  public cycleForm(direction: number): void {
    if (this.channel) return;
    this.form = (this.form + direction + FIRE_FORMS.length) % FIRE_FORMS.length;
    this.audio.playInterfaceCue(false);
  }

  public onMouseDown(button: number, carryActive: boolean, alternate = false): void {
    if (carryActive) return;
    if (button === 2) {
      if (this.chargingWave) {
        this.chargingWave = false;
        this.waveChargeSec = 0;
        this.getFireEffects().setWavePreview(false, [], this.settings.blueFlame);
        return;
      }
      this.triggerSweepingArc();
    } else if (button === 0) {
      if (alternate && !this.chargingWave) {
        this.channel = true;
        this.channelTime = this.nextHeat = 0;
        this.wallOrigin = undefined;
        this.lmbHeld = this.streaming = false;
        this.audio.playFireCast('arc');
        return;
      }
      this.lmbHeld = true;
      this.lmbDownMs = performance.now();
    }
  }

  public onMouseUp(button: number, playing: boolean): void {
    if (button !== 0) return;
    if (this.channel) {
      this.channel = false;
      this.flamePath.length = 0;
      return;
    }
    const heldMs = this.lmbDownMs >= 0 ? performance.now() - this.lmbDownMs : 999;
    const wasStreaming = this.streaming;
    this.lmbHeld = false;
    this.lmbDownMs = -1;
    this.streaming = false;
    if (!playing) return;
    if (!wasStreaming && heldMs < 200) {
      this.launchFlameJab();
    }
  }

  private stepFireForm(dt: number): void {
    const form = FIRE_FORMS[this.form];
    const energy = this.power ? this.power(form === 'Fire Jets' ? 1.25 : .9, dt) : 1;
    if (energy === undefined) {
      this.channel = false;
      return;
    }
    this.channelEnergy = energy;
    this.channelTime += dt;
    this.nextHeat -= dt;
    if (form === 'Fire Jets') {
      const thrust = this.camDir.clone().multiplyScalar(-15 * dt * energy);
      if (this.player.getVelocity().dot(thrust.clone().normalize()) < 16) this.player.applyExternalImpulse(thrust);
    }
    if (this.nextHeat > 0 && this.flamePath.length) return;
    const period = .083;
    this.nextHeat = period;
    this.flamePath.length = 0;
    const side = new THREE.Vector3().crossVectors(this.camDir, UP).normalize();
    const start = this.eyePos.clone().addScaledVector(this.camDir, .41).addScaledVector(UP, -.26);
    let direction = this.camDir;
    this.ribbonWidth = form === 'Fire Breath' ? .7 : form === 'Fire Whip' ? .22 : .36;
    if (form === 'Fire Ring' || form === 'Fire Wall') {
      const feet = this.player.getFeetPosition();
      if (form === 'Fire Wall' && !this.wallOrigin) {
        const hit = sweepRayFirstSolid(this.physics, this.eyePos, this.camDir, 7.5, this.player.getCollider(), this.player.getBody());
        this.wallOrigin = hit?.point.clone() ?? feet.clone().addScaledVector(this.camDir, 6);
        this.wallOrigin.y = getTerrainHeight(this.wallOrigin.x, this.wallOrigin.z);
        this.wallSide.copy(side);
      }
      for (let i = 0; i < 10; i++) {
        const angle = i * Math.PI * .2;
        const center = this.wallOrigin ? this.wallOrigin.clone().addScaledVector(this.wallSide, (i - 4.5) * .67) :
          feet.clone().add(new THREE.Vector3(Math.cos(angle) * 2.65, 0, Math.sin(angle) * 2.65));
        const rise = .63 + .18 * Math.sin(i * 1.7 + this.channelTime * 13);
        center.y += rise;
        this.flamePath.push(center);
      }
    } else {
      if (form === 'Fire Jets') direction = this.camDir.clone().add(new THREE.Vector3(0, -.3, 0)).normalize();
      const range = form === 'Fire Whip' ? 10 : form === 'Fire Breath' ? 7.8 : 4.2;
      this.flamePath.push(start);
      for (let i = 1; i <= 9; i++) {
        const fraction = i / 9;
        const bend = form === 'Fire Whip' ? Math.sin(fraction * 4 - this.channelTime * 6) * fraction * 1.9 : 0;
        const next = start.clone().addScaledVector(direction, range * fraction).addScaledVector(side, bend);
        const prior = this.flamePath[this.flamePath.length - 1];
        const segment = next.clone().sub(prior);
        const length = segment.length();
        const hit = sweepRayFirstSolid(this.physics, prior, segment.divideScalar(length), length,
          this.player.getCollider(), this.player.getBody());
        this.flamePath.push(hit?.point ?? next);
        if (hit) break;
      }
    }
    const props = new Set<number>();
    const actors = new Set<ActorKey>();
    const heat = this.settings.heatOutput * energy * period;
    for (const [index, point] of this.flamePath.entries()) {
      const radius = form === 'Fire Breath' ? .55 + index * .19 : form === 'Fire Wall' ? 1.2 : .78;
      const eye = this.eyePos;
      const fromCaster = point.clone().sub(eye);
      const length = fromCaster.length();
      if ((form === 'Fire Ring' || form === 'Fire Wall') && length > .15 &&
        sweepRayFirstSolid(this.physics, eye, fromCaster.divideScalar(length), length - .15,
          this.player.getCollider(), this.player.getBody())) continue;
      for (const { entity } of querySphereCandidates(this.physics, point, radius, { requireDynamic: false, maxCandidates: 5 })) {
        if (props.has(entity.id) || entity.temporallyFrozen) continue;
        props.add(entity.id);
        this.materialState.addHeat(entity, heat * 1.53);
      }
      this.physics.visitActors(point, radius, (actor, out, falloff) => {
        if (actors.has(actor.key)) return;
        actors.add(actor.key);
        this.physics.actors?.hit(actor, out.multiplyScalar(heat * 2.8), heat * (18 + falloff * 9), point, this.damageSource);
      }, { exclude: this.player.getCollider(), occlusion: true });
      if (point.y - getTerrainHeight(point.x, point.z) < 1.4) {
        this.fireGrid.addHeatAt(point.x, point.z, heat * .9, point.x, point.z, this.settings.spreadRadius);
      }
      if (index % 2 === 0) this.getFireEffects().spawnFlame(point, new THREE.Vector3(0, 2.5, 0), this.settings.blueFlame,
        .28, 'ember', this.settings.effectIntensity);
    }
  }

  private updateOrigins(): void {
    this.player.getCameraOriginAndDir(this.camOrigin, this.camDir);
    this.player.getEyePosition(this.eyePos);
    const hand = this.player.getCastOriginWorld();
    this.castOrigin.copy(this.player.viewMode === 'first' ? this.eyePos : hand);
  }

  private launchFlameJab(): void {
    if (this.packets.length >= 16) return;
    const output = this.power ? this.power(.75) : 1;
    if (output === undefined) return;
    this.updateOrigins();
    const hit = sweepRayFirstSolid(
      this.physics,
      this.camOrigin,
      this.camDir,
      40,
      this.player.getCollider(),
      this.player.getBody()
    );
    const target = hit ? hit.point : this.camOrigin.clone().addScaledVector(this.camDir, 24);
    const dir = target.clone().sub(this.castOrigin).normalize();

    this.packets.push({
      pos: this.castOrigin.clone().addScaledVector(dir, 0.35),
      dir,
      speed: 22,
      traveled: 0,
      maxRange: 22 * Math.sqrt(output),
      radius: 0.45,
      hitIds: new Set<number>(),
    });
    this.lastAction = 'jab';
    this.actionAge = 0;
    this.audio.playFireCast('jab');
  }

  private triggerSweepingArc(): void {
    if (this.power && this.power() === undefined) return;
    this.updateOrigins();
    const fwd = new THREE.Vector3(this.camDir.x, 0, this.camDir.z);
    if (fwd.lengthSq() < 1e-4) fwd.set(0, 0, -1);
    else fwd.normalize();
    const right = new THREE.Vector3().crossVectors(fwd, UP).normalize();
    this.activeSweep = {
      elapsed: 0,
      duration: 0.25,
      origin: this.eyePos.clone(),
      forward: fwd,
      right,
      hitIds: new Set<number>(),
    };
    this.lastAction = 'arc';
    this.actionAge = 0;
    this.audio.playFireCast('arc');
  }

  private launchFireWave(): void {
    if (this.power && this.power(.8 + this.waveChargeSec * .4) === undefined) return;
    if (this.waves.length >= 6) return;
    this.updateOrigins();
    const charge = THREE.MathUtils.clamp(this.waveChargeSec / 0.9, 0, 1);
    const maxRange = THREE.MathUtils.lerp(16, this.settings.waveRange, charge);
    const width = THREE.MathUtils.lerp(2.6, 5.6, charge);
    const fwd = new THREE.Vector3(this.camDir.x, 0, this.camDir.z);
    if (fwd.lengthSq() < 1e-4) fwd.set(0, 0, -1);
    else fwd.normalize();
    const right = new THREE.Vector3().crossVectors(fwd, UP).normalize();

    this.waves.push({
      origin: this.player.getFeetPosition().add(new THREE.Vector3(0, 0.65, 0)),
      dir: fwd,
      right,
      width,
      traveled: 0,
      maxRange,
      speed: 24,
      hitIds: new Set<number>(),
    });
    this.getFireEffects().setWavePreview(false, [], this.settings.blueFlame);
    this.lastAction = 'wave';
    this.actionAge = 0;
    this.audio.playFireCast('wave');
  }

  private extinguishTargeted(): void {
    this.updateOrigins();
    const hit = sweepRayFirstSolid(
      this.physics,
      this.camOrigin,
      this.camDir,
      24,
      this.player.getCollider(),
      this.player.getBody()
    );
    const center = hit ? hit.point : this.eyePos.clone().addScaledVector(this.camDir, 8);
    let count = this.fireGrid.extinguishInRadius(center, 6.5, 0.45);
    count += this.fireGrid.extinguishInRadius(this.player.getFeetPosition(), 4.5, 0.35);

    const targets = queryConeCandidates(this.physics, this.eyePos, this.camDir, 14, THREE.MathUtils.degToRad(32), {
      requireDynamic: false,
      excludeHeld: false,
      playerCollider: this.player.getCollider(),
      playerBody: this.player.getBody(),
      checkOcclusion: true,
    });
    for (const c of targets) {
      if (this.materialState.extinguishEntity(c.entity, 0.3)) {
        count++;
      }
    }
    const fx = this.getFireEffects();
    for (let i = 0; i < 14; i++) {
      fx.spawnSmoke(
        center.clone().add(new THREE.Vector3((Math.random() - 0.5) * 3, 0.4, (Math.random() - 0.5) * 3)),
        new THREE.Vector3((Math.random() - 0.5) * 2, 1.8 + Math.random(), (Math.random() - 0.5) * 2),
        0.75,
        true,
        this.settings.effectIntensity
      );
    }
    this.audio.playFireCast('extinguish');
    if (!count) this.showFeedback('No fire in reach', 850);
  }

  public stepFixed(worldDt: number, realDt: number): void {
    this.updateOrigins();
    const fx = this.getFireEffects();
    const blue = this.settings.blueFlame;
    const inten = this.settings.effectIntensity;
    if (this.channel && worldDt > 0) this.stepFireForm(worldDt);

    if (this.lmbHeld && this.lmbDownMs >= 0 && performance.now() - this.lmbDownMs >= 200) {
      this.streaming = true;
    }
    if (this.chargingWave) {
      this.waveChargeSec = Math.min(1.0, this.waveChargeSec + realDt);
    }

    // 1. Sustained Fire Stream (LMB hold >= 0.2s)
    if (this.streaming && worldDt > 0 && this.power && this.power(1, worldDt) === undefined) {
      this.streaming = false;
      this.lmbHeld = false;
    }
    if (this.streaming && worldDt > 0) {
      const range = 12;
      const halfAngle = THREE.MathUtils.degToRad(17);
      this.physics.visitActors(this.eyePos, range, (actor, _dir, falloff) => {
        this.physics.actors?.hit(actor, this.camDir.clone().multiplyScalar(2 * worldDt * falloff),
          (12 + 13 * falloff) * this.settings.heatOutput * worldDt, this.eyePos, this.damageSource);
      }, { direction: this.camDir, cosine: Math.cos(halfAngle), exclude: this.player.getCollider() });
      const candidates = queryConeCandidates(this.physics, this.eyePos, this.camDir, range, halfAngle, {
        requireDynamic: false,
        excludeHeld: false,
        playerCollider: this.player.getCollider(),
        playerBody: this.player.getBody(),
        checkOcclusion: true,
      });
      for (const c of candidates) {
        const heatGain = (0.68 + 0.52 * c.falloff) * this.settings.heatOutput * worldDt;
        const evs: { kind: string; position: THREE.Vector3 }[] = [];
        this.materialState.addHeat(c.entity, heatGain, evs as never);
        for (const ev of evs) {
          if (ev.kind === 'ignite') this.audio.playFireCast('ignite');
          else if (ev.kind === 'steam') this.audio.playFireCast('hiss');
        }
        if (!c.entity.isFixed && c.entity.body.isDynamic()) {
          applyBoundedImpulse(
            c.entity,
            this.camDir.clone().multiplyScalar(2.4 * c.falloff * worldDt * c.entity.body.mass()),
            c.point,
            6,
            16
          );
        }
      }
      // Heat terrain along stream ray
      const terrainHit = sweepRayFirstSolid(
        this.physics,
        this.eyePos,
        this.camDir,
        range,
        this.player.getCollider(),
        this.player.getBody()
      );
      if (terrainHit && terrainHit.isTerrain) {
        this.fireGrid.addHeatAt(
          terrainHit.point.x,
          terrainHit.point.z,
          0.95 * this.settings.heatOutput * worldDt,
          terrainHit.point.x,
          terrainHit.point.z,
          this.settings.spreadRadius
        );
      }
      this.flamePath.length = 0;
      const visualEnd = terrainHit?.point ?? this.eyePos.clone().addScaledVector(this.camDir, range);
      for (let i = 0; i <= 6; i++) this.flamePath.push(this.castOrigin.clone().lerp(visualEnd, i / 6));
      this.ribbonWidth = .28;

      for (let i = 0; i < 3; i++) {
        const spread = new THREE.Vector3(
          (Math.random() - 0.5) * 0.28,
          (Math.random() - 0.5) * 0.22,
          (Math.random() - 0.5) * 0.28
        );
        const dir = this.camDir.clone().add(spread).normalize();
        fx.spawnFlame(
          this.castOrigin.clone().addScaledVector(dir, 0.35),
          dir.multiplyScalar(17 + Math.random() * 5),
          blue,
          0.38,
          'flame',
          inten
        );
      }
    }

    // 2. Swept Flame Jabs
    for (let i = this.packets.length - 1; i >= 0; i--) {
      const p = this.packets[i];
      const stepDist = Math.min(p.maxRange - p.traveled, p.speed * worldDt);
      if (stepDist <= 0.001) {
        this.packets.splice(i, 1);
        continue;
      }
      const hit = sweepRayFirstSolid(
        this.physics,
        p.pos,
        p.dir,
        stepDist + p.radius,
        this.player.getCollider(),
        this.player.getBody(),
        p.hitIds
      );

      if (hit) {
        const actor = this.physics.actors?.fromCollider(hit.collider);
        if (actor) this.physics.actors?.hit(actor, p.dir.clone().multiplyScalar(4.6),
          24 * this.settings.heatOutput, this.eyePos, this.damageSource);
        if (hit.entity) {
          p.hitIds.add(hit.entity.id);
          this.materialState.addHeat(hit.entity, 0.44 * this.settings.heatOutput);
          if (!hit.entity.isFixed && hit.entity.body.isDynamic()) {
            applyBoundedImpulse(hit.entity, p.dir.clone().multiplyScalar(5.5), hit.point, 12, 20);
          }
        } else if (hit.isTerrain) {
          this.fireGrid.addHeatAt(
            hit.point.x,
            hit.point.z,
            0.55 * this.settings.heatOutput,
            hit.point.x,
            hit.point.z,
            this.settings.spreadRadius
          );
        }
        for (let k = 0; k < 6; k++) {
          fx.spawnFlame(
            hit.point,
            hit.normal
              .clone()
              .add(new THREE.Vector3((Math.random() - 0.5) * 1.2, Math.random(), (Math.random() - 0.5) * 1.2))
              .multiplyScalar(3.5),
            blue,
            0.28,
            'ember',
            inten
          );
        }
        this.packets.splice(i, 1);
        continue;
      }

      p.pos.addScaledVector(p.dir, stepDist);
      p.traveled += stepDist;
      fx.spawnFlame(
        p.pos,
        p.dir.clone().multiplyScalar(3).add(new THREE.Vector3(0, 1.2, 0)),
        blue,
        0.24,
        'flame',
        inten
      );
      if (p.traveled >= p.maxRange) {
        this.packets.splice(i, 1);
      }
    }

    // 3. Horizontal Sweeping Arc (RMB, 120° over 0.25s, 7m)
    if (this.activeSweep) {
      const s = this.activeSweep;
      const prevT = s.elapsed / s.duration;
      s.elapsed = Math.min(s.duration, s.elapsed + worldDt);
      const nextT = s.elapsed / s.duration;
      const angMin = THREE.MathUtils.lerp(-Math.PI / 3, Math.PI / 3, prevT);
      const angMax = THREE.MathUtils.lerp(-Math.PI / 3, Math.PI / 3, nextT);

      for (let sub = 0; sub < 3; sub++) {
        const ang = THREE.MathUtils.lerp(angMin, angMax, sub / 2);
        const rayDir = s.forward
          .clone()
          .multiplyScalar(Math.cos(ang))
          .addScaledVector(s.right, Math.sin(ang))
          .normalize();
        fx.spawnFlame(
          s.origin.clone().addScaledVector(rayDir, 1.2),
          rayDir.clone().multiplyScalar(14),
          blue,
          0.32,
          'flame',
          inten
        );
      }

      const arcTargets = queryConeCandidates(this.physics, s.origin, s.forward, 7.2, Math.PI / 3, {
        requireDynamic: false,
        excludeHeld: false,
        playerCollider: this.player.getCollider(),
        playerBody: this.player.getBody(),
        checkOcclusion: true,
      });
      this.physics.visitActors(s.origin, 7.2, (actor, outward, falloff) => {
        if (s.hitIds.has(actor.key)) return;
        s.hitIds.add(actor.key);
        this.physics.actors?.hit(actor, outward.multiplyScalar(3.5 + 3 * falloff),
          19 * this.settings.heatOutput, s.origin, this.damageSource);
      }, { direction: s.forward, cosine: .5, exclude: this.player.getCollider() });
      for (const c of arcTargets) {
        if (s.hitIds.has(c.entity.id)) continue;
        s.hitIds.add(c.entity.id);
        this.materialState.addHeat(c.entity, 0.46 * this.settings.heatOutput);
        if (!c.entity.isFixed && c.entity.body.isDynamic()) {
          const pushDir = c.delta.clone().setY(0.25).normalize();
          applyBoundedImpulse(c.entity, pushDir.multiplyScalar(7.5 * c.entity.body.mass()), c.point, 11, 22);
        }
      }

      if (s.elapsed >= s.duration) {
        this.activeSweep = null;
      }
    }

    // 4. Traveling Fire Wave (Q release)
    for (let i = this.waves.length - 1; i >= 0; i--) {
      const w = this.waves[i];
      const stepDist = Math.min(w.maxRange - w.traveled, w.speed * worldDt);
      if (stepDist <= 0.001) {
        this.waves.splice(i, 1);
        continue;
      }
      w.traveled += stepDist;
      const frontCenter = w.origin.clone().addScaledVector(w.dir, w.traveled);
      frontCenter.y = getTerrainHeight(frontCenter.x, frontCenter.z) + 0.65;

      // Sample across wave front width, checking static blockers per lane
      let blockedLanes = 0;
      const lanes = 5;
      for (let l = 0; l < lanes; l++) {
        const u = (l / (lanes - 1) - 0.5) * w.width;
        const laneOrigin = w.origin.clone().addScaledVector(w.right, u);
        const laneHit = sweepRayFirstSolid(
          this.physics,
          laneOrigin,
          w.dir,
          w.traveled,
          this.player.getCollider(),
          this.player.getBody()
        );
        if (laneHit && laneHit.entity?.isFixed && !laneHit.entity.isFragment) {
          this.materialState.addHeat(laneHit.entity, 0.25 * this.settings.heatOutput * worldDt * 12);
          blockedLanes++;
          continue;
        }
        const pt = frontCenter.clone().addScaledVector(w.right, u);
        pt.y = getTerrainHeight(pt.x, pt.z) + 0.35;
        this.fireGrid.addHeatAt(pt.x, pt.z, 0.55 * this.settings.heatOutput, w.origin.x, w.origin.z, this.settings.spreadRadius);
        fx.spawnFlame(
          pt,
          w.dir.clone().multiplyScalar(5).add(new THREE.Vector3(0, 2.2, 0)),
          blue,
          0.36,
          'flame',
          inten
        );
      }

      const waveHits = queryConeCandidates(this.physics, frontCenter.clone().addScaledVector(w.dir, -1.5), w.dir, 3.2, Math.PI * 0.45, {
        requireDynamic: false,
        excludeHeld: false,
        playerCollider: this.player.getCollider(),
        playerBody: this.player.getBody(),
        checkOcclusion: true,
      });
      this.physics.visitActors(frontCenter.clone().addScaledVector(w.dir, -1.5), 3.2, (actor, _outward, falloff) => {
        if (w.hitIds.has(actor.key)) return;
        w.hitIds.add(actor.key);
        this.physics.actors?.hit(actor, w.dir.clone().multiplyScalar(6 + 3 * falloff),
          33 * this.settings.heatOutput, frontCenter, this.damageSource);
      }, { direction: w.dir, cosine: .15, exclude: this.player.getCollider() });
      for (const c of waveHits) {
        if (w.hitIds.has(c.entity.id)) continue;
        w.hitIds.add(c.entity.id);
        this.materialState.addHeat(c.entity, 0.56 * this.settings.heatOutput);
        if (!c.entity.isFixed && c.entity.body.isDynamic()) {
          applyBoundedImpulse(
            c.entity,
            w.dir.clone().add(new THREE.Vector3(0, 0.28, 0)).normalize().multiplyScalar(8.5 * c.entity.body.mass()),
            c.point,
            12,
            24
          );
        }
      }

      if (w.traveled >= w.maxRange || blockedLanes >= lanes) {
        this.waves.splice(i, 1);
      }
    }
  }

  public update(realDt: number, reducedFlashes: boolean): void {
    this.actionAge += realDt;
    this.updateOrigins();

    const fx = this.getFireEffects();
    if (this.chargingWave) {
      const charge = THREE.MathUtils.clamp(this.waveChargeSec / 0.9, 0, 1);
      const range = THREE.MathUtils.lerp(16, this.settings.waveRange, charge);
      const width = THREE.MathUtils.lerp(2.6, 5.6, charge);
      const fwd = new THREE.Vector3(this.camDir.x, 0, this.camDir.z).normalize();
      const right = new THREE.Vector3().crossVectors(fwd, UP).normalize();
      const previewPts: THREE.Vector3[] = [];
      for (let i = 0; i < 12; i++) {
        const u = (i / 11 - 0.5) * width;
        const p = this.player.getFeetPosition().addScaledVector(fwd, range).addScaledVector(right, u);
        p.y = getTerrainHeight(p.x, p.z) + 0.16;
        previewPts.push(p);
      }
      fx.setWavePreview(true, previewPts, this.settings.blueFlame);
    } else {
      fx.setWavePreview(false, [], this.settings.blueFlame);
    }

    let action: ElementalPoseInput['action'] = 'idle';
    let holdBlend = 0;
    if (this.channel) {
      action = this.form === 1 ? 'wall' : this.form === 3 ? 'field' : this.form === 0 ? 'whip' : 'stream';
      holdBlend = .92;
    } else if (this.streaming) {
      action = 'stream';
      holdBlend = 1.0;
    } else if (this.chargingWave) {
      action = 'wave';
      holdBlend = 0.85;
    } else if (this.actionAge < 0.35) {
      action = this.lastAction;
    }
    this.player.setElementalPose({
      ability: 'fire',
      action,
      age: this.actionAge,
      holdBlend,
      twoHanded: action === 'wave' || action === 'wall' || action === 'field',
    });

    const burnCells = this.fireGrid.getBurningCount();
    const lightPts: THREE.Vector3[] = [];
    if (this.channel) {
      const center = this.flamePath[Math.floor(this.flamePath.length * .5)];
      if (center) lightPts.push(center);
    } else if (this.streaming) {
      lightPts.push(this.castOrigin.clone().addScaledVector(this.camDir, 3.2));
    }
    for (const p of this.packets) {
      if (lightPts.length >= 3) break;
      lightPts.push(p.pos);
    }
    for (const c of this.fireGrid.getCells()) {
      if (lightPts.length >= 3) break;
      if (c.burning) lightPts.push(new THREE.Vector3(c.x, c.y + 0.8, c.z));
    }
    fx.update(realDt, realDt, lightPts, this.settings.blueFlame, this.settings.effectIntensity, reducedFlashes);
    fx.setFlameRibbon(this.channel || this.streaming ? this.flamePath : [], this.ribbonWidth,
      this.settings.effectIntensity * (this.channel ? this.channelEnergy : 1), this.settings.blueFlame, reducedFlashes,
      this.channel && this.form === 3);
    this.audio.setFireLoop(this.streaming ? 1 : this.channel ? .65 : 0, Math.min(1, burnCells / 8));
  }

  public getHudSnapshot(): FireHudSnapshot {
    let burningEntities = 0;
    for (const id of this.materialState.getActiveStates()) {
      if (this.materialState.getState(id)?.burning) burningEntities++;
    }
    const burningCells = this.fireGrid.getBurningCount();
    const charge = this.chargingWave ? THREE.MathUtils.clamp(this.waveChargeSec / 0.9, 0, 1) : 0;

    return {
      phase: this.channel ? FIRE_FORMS[this.form] : this.streaming
        ? 'Fire Stream'
        : this.chargingWave
          ? 'Charging Wave'
          : burningEntities + burningCells > 0
            ? 'Combustion Active'
            : 'Flame Ready',
      formLabel: FIRE_FORMS[this.form],
      channeling: !!this.channel,
      streaming: this.streaming,
      chargingWave: this.chargingWave,
      waveCharge: charge,
      burningEntities,
      burningCells,
      blueFlame: this.settings.blueFlame,
      reticleLabel: this.chargingWave
        ? `Wave · ${Math.round(THREE.MathUtils.lerp(16, this.settings.waveRange, charge))} m`
        : '',
      reticleTone: 'ready',
      reticleSub: this.chargingWave ? 'Release Q to cast' :
        `${FIRE_FORMS[this.form]} · Alt+LMB cast · Alt+wheel select`,
      feedback: this.feedback,
    };
  }
}
