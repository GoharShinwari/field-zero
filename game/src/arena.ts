import { BreakwaterDistrict } from './breakwaterDistrict';
import { LEGACY_VALLEY, MILL_POND } from './districtLayout';
import * as THREE from 'three';
import { AssetBank } from './assetLoader';
import { CONFIG, DEFAULT_ENVIRONMENT_GRAPHICS, EnvironmentGraphics, QUALITY_PRESETS, QualityPreset } from './config';
import { PhysicsRegistry } from './physics';
import { getBaselineTerrainHeight, getTerrainHeight, TerrainEditOptions, TerrainEditResult, TerrainSystem, waterAt } from './terrain';
import { VegetationSystem } from './vegetation';
import { VillageBuilder } from './village';
import { BUILDINGS, VALLEY, WORLD_BOUNDS } from './worldLayout';
import { EnvironmentState, RainVolume, WorldPreferences } from './environment';
import { buildRidgeCave, plantBanksAndFields } from './valleyLandmarks';

export class Arena {
  private scene: THREE.Scene;
  private physics: PhysicsRegistry;
  private assets: AssetBank;
  private staticGroup = new THREE.Group();
  private initializedStatic = false;

  public readonly environment: EnvironmentState;
  private readonly rain: RainVolume;
  private hemisphere!: THREE.HemisphereLight;
  private fill!: THREE.DirectionalLight;
  private readonly warmTwilight = new THREE.Color(0xffb27b);
  private readonly daylight = new THREE.Color(0xffe6c4);
  private readonly moonlight = new THREE.Color(0xa8b9ec);
  private readonly fog = new THREE.Fog(0xb4ced6, 115, 450);
  private readonly waterFog = new THREE.Color(0x386b76);
  private sunLight!: THREE.DirectionalLight;
  private terrain: TerrainSystem;
  private readonly coverRestorations: { revision: number; x: number; z: number; radius: number }[] = [];
  private skyDome!: THREE.Mesh;
  private vegetation: VegetationSystem;
  private village: VillageBuilder;
  public readonly district?: BreakwaterDistrict;
  private currentShadowDist = QUALITY_PRESETS.high.shadowDistance;
  private viewingDistance = 485;
  private groundCoverVisible = true;
  private readonly shadowFocus = new THREE.Vector3(Infinity, Infinity, Infinity);
  private readonly shadowDirection = new THREE.Vector3();
  private shadeDirty = true;
  private shadowInterval = 0;
  private nextShadow = 0;
  private nextDebrisCleanup = 0;
  private splashAllowance = 3;

  constructor(scene: THREE.Scene, physics: PhysicsRegistry, assets: AssetBank, prefs: WorldPreferences) {
    this.scene = scene;
    this.physics = physics;
    this.assets = assets;
    this.environment = new EnvironmentState(prefs);
    this.rain = new RainVolume(this.staticGroup);
    if (scene.fog instanceof THREE.Fog) this.fog = scene.fog;
    this.terrain = new TerrainSystem();
    this.vegetation = new VegetationSystem();
    this.village = new VillageBuilder(scene, physics, assets);
    if (assets.district) this.district = new BreakwaterDistrict(physics, assets.district);
  }

  public buildStaticEnvironment(initialQuality: QualityPreset): void {
    if (this.initializedStatic) return;
    this.initializedStatic = true;

    this.skyDome = this.terrain.build(this.staticGroup, this.physics, this.assets.particles.smoke);
    this.terrain.excludeFromReflection(this.rain.reflectionObject);
    this.terrain.excludeFromReflection(this.vegetation.groundCover);
    if (this.district) this.district.buildStatic(this.staticGroup);
    else {
      this.vegetation.buildStatic(this.staticGroup, this.assets, this.physics, BUILDINGS, initialQuality);
      buildRidgeCave(this.staticGroup, this.physics);
      plantBanksAndFields(this.staticGroup);
    }
    const hemi = this.hemisphere = new THREE.HemisphereLight(0xbbdbe8, LEGACY_VALLEY ? 0x65775a : 0x777c76, 1.0);
    this.staticGroup.add(hemi);

    const preset = QUALITY_PRESETS[initialQuality];
    this.currentShadowDist = preset.shadowDistance;

    this.sunLight = new THREE.DirectionalLight(0xffebc9, 2.55);
    this.sunLight.position.copy(this.environment.lightDirection).multiplyScalar(95);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(preset.shadowMapSize, preset.shadowMapSize);
    this.sunLight.shadow.camera.near = 10;
    this.sunLight.shadow.camera.far = 210;
    const d = this.currentShadowDist;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.00045;
    this.sunLight.shadow.normalBias = LEGACY_VALLEY ? .022 : .017;
    this.staticGroup.add(this.sunLight);
    this.staticGroup.add(this.sunLight.target);

    const skyFill = this.fill = new THREE.DirectionalLight(0xa6cce5, 0.63);
    skyFill.position.set(47, 28, -40);
    this.staticGroup.add(skyFill);

    const half = WORLD_BOUNDS.innerEdge + 2;
    for (const side of [-half, half]) {
      this.physics.protectCollider(this.physics.addStaticBox(0, 20, side, half, 40, 2), 'World boundary');
      this.physics.protectCollider(this.physics.addStaticBox(side, 20, 0, 2, 40, half), 'World boundary');
    }

    this.scene.add(this.staticGroup);
    this.applyQuality(initialQuality);
  }

  public applyQuality(preset: QualityPreset, graphics: EnvironmentGraphics = DEFAULT_ENVIRONMENT_GRAPHICS): void {
    const select = (setting: QualityPreset | 'auto') => setting === 'auto' ? preset : setting;
    this.vegetation.applyQuality(select(graphics.vegetation));
    this.terrain.setWaterQuality(select(graphics.water));
    this.viewingDistance = { low: 185, medium: 315, high: 485 }[select(graphics.distance)];
    this.shadeDirty = true;
    this.rain.quality(preset);
    if (!this.sunLight) return;

    const shadows = select(graphics.shadows);
    const cfg = QUALITY_PRESETS[shadows];
    this.shadowInterval = shadows === 'high' ? 0 : shadows === 'medium' ? 30 : 50;
    this.currentShadowDist = cfg.shadowDistance;
    const d = this.currentShadowDist;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.camera.updateProjectionMatrix();

    if (this.sunLight.shadow.mapSize.width !== cfg.shadowMapSize) {
      this.sunLight.shadow.mapSize.set(cfg.shadowMapSize, cfg.shadowMapSize);
      if (this.sunLight.shadow.map) {
        this.sunLight.shadow.map.dispose();
        this.sunLight.shadow.map = null;
      }
    }
  }

  public update(dt: number, focusTarget: THREE.Vector3, camera: THREE.Vector3,
    reducedFlashes: boolean, sheltered: boolean): void {
    const state = this.environment;
    state.update(dt, reducedFlashes);
    this.terrain.update(state);
    this.vegetation.update(state.elapsed, state.windVector);
    if (this.district) this.district.update(state.elapsed, state.windVector.length(), focusTarget, this.terrain.editRevision);
    else this.village.update(state.elapsed, state.daylight * (1 - state.cloud * .25), focusTarget);
    this.rain.update(state, camera, sheltered);
    this.scene.environmentIntensity = .17 + state.daylight * (.20 - state.cloud * .06);
    this.hemisphere.color.copy(state.horizon).lerp(state.zenith, .28);
    this.hemisphere.intensity = .70 + (LEGACY_VALLEY ? .77 : .51) * state.daylight + state.flash;
    this.fill.intensity = .15 + (LEGACY_VALLEY ? .17 : .13) * state.daylight;
    const sunBlend = THREE.MathUtils.smoothstep(state.daylight, .24, .65);
    this.sunLight.color.copy(this.moonlight).lerp(this.daylight, sunBlend);
    this.sunLight.color.lerp(this.warmTwilight, state.twilight * .38 * sunBlend);
    this.sunLight.intensity = .29 * (1 - state.daylight) + (LEGACY_VALLEY ? 2.38 : 2.66) * state.daylight *
      (1 - state.cloud * .78) * state.preferences.sunlightMultiplier;

    if (this.sunLight) {
      const snap = 2.0;
      const tx = Math.round(focusTarget.x / snap) * snap;
      const ty = Math.round(focusTarget.y / snap) * snap;
      const tz = Math.round(focusTarget.z / snap) * snap;
      if (this.shadowFocus.x !== tx || this.shadowFocus.y !== ty || this.shadowFocus.z !== tz ||
          this.shadowDirection.angleTo(state.lightDirection) > .004) {
        this.shadowFocus.set(tx, ty, tz);
        this.shadowDirection.copy(state.lightDirection);
        this.shadeDirty = true;
      }
      this.sunLight.target.position.copy(this.shadowFocus);
      this.sunLight.position
        .copy(this.sunLight.target.position)
        .addScaledVector(this.shadowDirection, 95);
    }
  }

  public showGroundCover(visible: boolean): void { this.groundCoverVisible = visible; }

  public consumeSkyUpdate(): boolean { return this.terrain.consumeSkyUpdate(); }

  public prepareView(camera: THREE.PerspectiveCamera, renderer?: THREE.WebGLRenderer, moving = false): void {
    this.vegetation.prepareView(camera.position, this.viewingDistance, this.groundCoverVisible);
    this.district?.prepareView();
    const state = this.environment;
    const eye = camera.position;
    const water = eye.y < VALLEY.waterLevel ? waterAt(eye.x, eye.z) : null;
    const immersion = water ? THREE.MathUtils.smoothstep(water.surfaceY - eye.y, .05, .65) : 0;
    this.fog.color.copy(state.horizon).lerp(this.waterFog, immersion);
    this.fog.near = THREE.MathUtils.lerp(
      THREE.MathUtils.lerp(this.viewingDistance * (LEGACY_VALLEY ? .25 : .27), 8, state.fog), 2.6, immersion);
    this.fog.far = THREE.MathUtils.lerp(THREE.MathUtils.lerp(this.viewingDistance, 58, state.fog), 27, immersion);
    if (!renderer) return;
    // Shadow maps still update for moving bodies; menus and static views reuse the last map.
    this.sunLight.shadow.autoUpdate = false;
    const now = performance.now();
    if (this.shadeDirty || (moving && now >= this.nextShadow)) {
      this.sunLight.shadow.needsUpdate = true;
      this.nextShadow = now + this.shadowInterval;
      this.shadeDirty = false;
    }
    this.terrain.prepareWater(renderer, this.scene, camera);
  }

  public splash(position: THREE.Vector3, strength: number): void {
    this.terrain.splash(position,strength);
  }

  public stepDistrictWater(dt: number): void {
    if (!this.district || dt <= 0) return;
    for (const entity of this.physics.movableEntities) {
      if (entity.temporallyFrozen || !entity.body.isDynamic() || entity.body.isSleeping()) continue;
      const { x, y, z } = entity.currPos;
      if (x < 32 && (Math.abs(x - MILL_POND.x) > 32 || Math.abs(z - MILL_POND.z) > 26)) continue;
      const top = VALLEY.waterLevel;
      if (y > top + entity.assembly.boundingRadius) continue;
      const water = waterAt(x, z);
      if (!water) continue;
      const velocity = entity.body.linvel();
      const depth = Math.min(1.7, entity.assembly.boundingRadius);
      if (entity.prevPos.y >= top && y < top && velocity.y < -1.35 && this.splashAllowance > 0) {
        this.splashAllowance--;
        this.splash(entity.currPos, Math.min(1, Math.abs(velocity.y) * .10 + depth * .24));
      }
      const submerged = THREE.MathUtils.clamp((top + depth - y) / (depth * 2), 0, 1);
      const buoyancy = entity.kind === 'wood' ? 1.65 : entity.kind === 'metal' ? .52 : .37;
      if (submerged > 0) {
        const impulse = entity.body.mass() * dt * submerged;
        entity.body.applyImpulse({ x: (water.flow[0] * 1.2 - velocity.x) * impulse * 1.7,
          y: (9.81 * buoyancy - velocity.y * 2.8) * impulse,
          z: (water.flow[1] * 1.2 - velocity.z) * impulse * 1.7 }, true);
      }
    }
  }

  public finishDistrictPhysics(player: THREE.Vector3, dt: number): void {
    if (!this.district) return;
    this.splashAllowance = 3;
    this.nextDebrisCleanup -= dt;
    if (this.nextDebrisCleanup > 0 || dt <= 0) return;
    this.nextDebrisCleanup = 1.2;
    if (this.physics.getActiveFragmentCount() < CONFIG.slicer.maxActiveFragments * .78) return;
    let retired = 0;
    for (const entity of this.physics.movableEntities) {
      if (!entity.isFragment || entity.temporallyFrozen || !entity.body.isSleeping() ||
        entity.assembly.volume > .13 || entity.currPos.distanceToSquared(player) < 57 ** 2) continue;
      this.physics.removeSliceable(entity);
      if (++retired === 7) break;
    }
  }

  public getSkyDome(): THREE.Mesh {
    return this.skyDome;
  }

  public getTerrainEditRevision(): number {
    return this.terrain.editRevision;
  }

  public editTerrain(params: TerrainEditOptions): TerrainEditResult {
    const res = this.terrain.applyTerrainEdit(this.physics, params);
    if (res.ok) {
      this.vegetation.suppressCoverInRadius(params.x, params.z, params.radius);
      this.shadeDirty = true;
    }
    return res;
  }

  public resetTerrain(): void {
    this.terrain.resetTerrain(this.physics);
    this.vegetation.restoreAllCover();
    this.coverRestorations.length = 0;
    this.shadeDirty = true;
  }

  public dirtyTerrainCenters(radius: number): { x: number; z: number }[] {
    return this.terrain.dirtyRepairCenters(radius);
  }

  public hasDirtyTerrainAt(x: number, z: number, radius: number): boolean {
    return this.terrain.hasDirtySamplesInRadius(x, z, radius);
  }

  public terrainRepairBlocker(x: number, z: number, radius: number,
    playerCollider: Parameters<TerrainSystem['terrainRepairBlocker']>[4]): string | undefined {
    return this.terrain.terrainRepairBlocker(this.physics, x, z, radius, playerCollider);
  }

  public restoreTerrainPatch(params: {
    x: number;
    z: number;
    radius: number;
    validatePreCommit?: (deltaAt: (px: number, pz: number) => number) => string | null;
  }): TerrainEditResult {
    const res = this.terrain.restorePatchToBaseline(this.physics, params);
    if (res.ok) {
      if (this.coverRestorations.length >= 512) this.coverRestorations.shift();
      this.coverRestorations.push({ revision: res.revision, x: params.x, z: params.z, radius: params.radius });
      this.vegetation.restoreCoverWhere((x, z) =>
        Math.hypot(x - params.x, z - params.z) <= params.radius &&
        Math.abs(getTerrainHeight(x, z) - getBaselineTerrainHeight(x, z)) < 0.025);
      this.shadeDirty = true;
    }
    return res;
  }

  public restoreTerrainToRevision(targetRev: number): boolean {
    if (targetRev === this.terrain.editRevision) return true;
    const ok = this.terrain.restoreToRevision(this.physics, targetRev);
    if (ok) {
      if (targetRev === 0) {
        this.vegetation.restoreAllCover();
        this.coverRestorations.length = 0;
      } else {
        const atBaseline = (x: number, z: number) => Math.abs(getTerrainHeight(x, z) - getBaselineTerrainHeight(x, z)) < 0.025;
        this.vegetation.restoreCoverWhere(atBaseline);
        while (this.coverRestorations.length && this.coverRestorations[this.coverRestorations.length - 1].revision > targetRev) {
          const change = this.coverRestorations.pop()!;
          this.vegetation.suppressCoverInRadius(change.x, change.z, change.radius, (x, z) => !atBaseline(x, z));
        }
      }
      this.shadeDirty = true;
    }
    return ok;
  }

  public captureTerrainCheckpoint() {
    return {
      terrain: this.terrain.captureCheckpoint(), cover: this.vegetation.captureCoverCheckpoint(),
      coverRestorations: this.coverRestorations.slice(),
    };
  }

  public restoreTerrainCheckpoint(snapshot: ReturnType<Arena['captureTerrainCheckpoint']>): void {
    this.terrain.restoreCheckpoint(this.physics, snapshot.terrain);
    this.vegetation.restoreCoverCheckpoint(snapshot.cover);
    this.coverRestorations.splice(0, this.coverRestorations.length, ...snapshot.coverRestorations);
    this.shadeDirty = true;
  }

  public spawnProps(): void {
    this.shadeDirty = true;
    if (this.district) this.district.spawnProps();
    else {
      this.village.buildAll();
      this.vegetation.spawnDestructibles(this.physics);
    }
  }

  public spawnFallingBlockNear(playerPos: THREE.Vector3, forward: THREE.Vector3): boolean {
    return this.village.spawnFallingBlockNear(playerPos, forward);
  }
}
