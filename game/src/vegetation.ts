import * as THREE from 'three';
import { AssetBank } from './assetLoader';
import { CONFIG, QUALITY_PRESETS, QualityPreset } from './config';
import { getOuterMaterialId } from './materials';
import { prepareVisualAssemblyFromObject } from './meshSlicer';
import { PhysicsRegistry } from './physics';
import { FIELD_PLOTS, VALLEY } from './worldLayout';
import {
  getPathWeight,
  getRiverDistance,
  getSquareWeight,
  getTerrainHeight,
  isInWaterZone,
  waterAt,
} from './terrain';

function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

export interface BuildingPad {
  x: number;
  z: number;
  radius: number;
}

interface PlacedTreeSpec {
  x: number;
  y: number;
  z: number;
  yaw: number;
  scale: number;
  key: string;
  sliceable: boolean;
}

interface PlacedRockSpec {
  x: number;
  y: number;
  z: number;
  yaw: number;
  scale: number;
  key: string;
  sliceable: boolean;
}

export class VegetationSystem {
  private windUniforms = { uTime: { value: 0 }, uWind: { value: new THREE.Vector3() } };
  private grassMeshes: THREE.InstancedMesh[] = [];
  private grassBaseCounts: number[] = [];
  private flowerDensityMeshes: THREE.InstancedMesh[] = [];
  private flowerBaseCounts: number[] = [];
  private savedCoverMatrices = new Map<THREE.InstancedMesh, Float32Array>();
  private zeroScaleMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
  private density = 1;
  public readonly groundCover = new THREE.Group();
  private readonly matrix = new THREE.Matrix4();
  private readonly location = new THREE.Vector3();
  private readonly color = new THREE.Color();

  private scenic = new Map<string, { geometry: THREE.BufferGeometry; material: THREE.Material | THREE.Material[]; matrices: THREE.Matrix4[] }>();
  private sliceableTrees: PlacedTreeSpec[] = [];
  private sliceableRocks: PlacedRockSpec[] = [];
  private assets!: AssetBank;

  public buildStatic(
    group: THREE.Group,
    assets: AssetBank,
    physics: PhysicsRegistry,
    buildingPads: BuildingPad[],
    initialQuality: QualityPreset
  ): void {
    this.assets = assets;
    this.buildTreesAndRocks(assets, physics, buildingPads);
    this.buildShore(assets.shore);
    for (const { geometry, material, matrices } of this.scenic.values()) {
      const batch = new THREE.InstancedMesh(geometry, material, matrices.length);
      matrices.forEach((matrix, i) => batch.setMatrixAt(i, matrix));
      batch.computeBoundingSphere();
      batch.receiveShadow = true;
      group.add(batch);
    }
    this.scenic.clear();
    group.add(this.groundCover);
    this.buildGrassAndFlowers(this.groundCover, assets, buildingPads);
    this.buildUnderstory(group, assets);
    this.grassMeshes = this.splitCover(this.groundCover,this.grassMeshes);
    this.flowerDensityMeshes = this.splitCover(this.groundCover,this.flowerDensityMeshes);
    this.grassBaseCounts = this.grassMeshes.map((mesh) => mesh.count);
    this.flowerBaseCounts = this.flowerDensityMeshes.map((mesh) => mesh.count);
    this.applyQuality(initialQuality);
  }

  private isExcludedForGrass(x: number, z: number, pads: BuildingPad[]): boolean {
    if (isInWaterZone(x, z)) return true;
    if (getPathWeight(x, z) > 0.22) return true;
    if (getSquareWeight(x, z) > 0.15) return true;
    if (Math.abs(x - VALLEY.cave.entrance[0]) < 9 && z < -122 && z > -150) return true;
    if (FIELD_PLOTS.some((p) => p.kind === 'grain' && Math.abs(x-p.center[0]) < p.size[0]/2 &&
      Math.abs(z-p.center[1]) < p.size[1]/2)) return true;
    for (const p of pads) {
      if (Math.hypot(x - p.x, z - p.z) < p.radius) return true;
    }
    return false;
  }

  private createWindGrassMaterial(baseColor: number): THREE.MeshStandardMaterial {
    const mat = new THREE.MeshStandardMaterial({
      color: baseColor,
      roughness: 0.85,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = this.windUniforms.uTime;
      shader.uniforms.uWind = this.windUniforms.uWind;
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           uniform float uTime;
           uniform vec3 uWind;`
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
           #ifdef USE_INSTANCING
             vec4 wp = instanceMatrix * vec4(transformed, 1.0);
             float swayPhase = uTime * 2.1 + wp.x * 0.28 + wp.z * 0.22;
           #else
             float swayPhase = uTime * 2.1;
           #endif
           float hFactor = clamp(position.y / 0.5, 0.0, 1.0);
           vec3 localWind = uWind;
           #ifdef USE_INSTANCING
             localWind = transpose(mat3(instanceMatrix)) * uWind;
           #endif
           transformed.xz += localWind.xz * (.26 + sin(swayPhase) * .16) * hFactor * hFactor;`
        );
    };
    return mat;
  }

  private extractFirstMeshGeometry(group: THREE.Group): {
    geom: THREE.BufferGeometry;
    mat: THREE.Material;
  } | null {
    let found: THREE.Mesh | null = null;
    group.traverse((obj) => {
      if (!found && obj instanceof THREE.Mesh) found = obj;
    });
    if (!found) return null;
    const mesh = found as THREE.Mesh;
    return { geom: mesh.geometry, mat: mesh.material as THREE.Material };
  }

  private buildGrassAndFlowers(
    group: THREE.Group,
    assets: AssetBank,
    pads: BuildingPad[]
  ): void {
    // Use real KayKit grass mesh geometry if available, with wind shader!
    const kayGrass = assets.grassModels.grass1
      ? this.extractFirstMeshGeometry(assets.grassModels.grass1)
      : null;

    const bladeGeom = kayGrass
      ? kayGrass.geom
      : new THREE.PlaneGeometry(0.14, 0.45);
    const grassMat = this.createWindGrassMaterial(0xffffff);

    // Real Quaternius Flower_3_Group / Flower_4_Group meshes for lush, modeled multi-petal flowers!
    const f3Info = assets.flowers.flower3
      ? this.extractFirstMeshGeometry(assets.flowers.flower3)
      : null;
    const f4Info = assets.flowers.flower4
      ? this.extractFirstMeshGeometry(assets.flowers.flower4)
      : null;

    const rng = mulberry32(9001);
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    const gSun = new THREE.Color(0x9eb86c);
    const gShad = new THREE.Color(0x587b55);

    // Extra colorful petal accent discs mixed with Quaternius modeled flower clusters
    const petalGeom = new THREE.CircleGeometry(0.095, 6);
    petalGeom.rotateX(-Math.PI * 0.42);
    petalGeom.translate(0, 0.24, 0);
    const petalMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.65,
      side: THREE.DoubleSide,
    });
    const flowerPalette = [
      new THREE.Color(0xaa8ed2),
      new THREE.Color(0xfff3d3),
      new THREE.Color(0xe9bb61),
      new THREE.Color(0x99b5dc),
    ];

    interface GrassZone {
      cx: number;
      cz: number;
      radius: number;
      blades: number;
      flowers: number;
      modeledFlowers: number;
    }
    const zones: GrassZone[] = [
      { cx: -100, cz: 113, radius: 20, blades: 2500, flowers: 260, modeledFlowers: 86 },
      { cx: -72, cz: 113, radius: 17, blades: 2050, flowers: 230, modeledFlowers: 66 },
      { cx: -54, cz: 70, radius: 35, blades: 2500, flowers: 175, modeledFlowers: 90 },
      { cx: 0, cz: 0, radius: 48, blades: 2000, flowers: 145, modeledFlowers: 45 },
      { cx: 100, cz: 92, radius: 36, blades: 1800, flowers: 140, modeledFlowers: 60 },
      { cx: -115, cz: -60, radius: 36, blades: 1600, flowers: 240, modeledFlowers: 35 },
      { cx: 92, cz: -72, radius: 34, blades: 1400, flowers: 200, modeledFlowers: 30 },
      { cx: 56, cz: 12, radius: 30, blades: 1500, flowers: 300, modeledFlowers: 45 },
      { cx: -25, cz: -141, radius: 21, blades: 650, flowers: 130, modeledFlowers: 35 },
      { cx: -114, cz: -134, radius: 29, blades: 950, flowers: 130, modeledFlowers: 30 },
    ];

    for (const z of zones) {
      const grassMatrices: THREE.Matrix4[] = [];
      const grassColors: THREE.Color[] = [];
      const petalMatrices: THREE.Matrix4[] = [];
      const petalColors: THREE.Color[] = [];
      const f3Matrices: THREE.Matrix4[] = [];
      const f4Matrices: THREE.Matrix4[] = [];

      let attempts = 0;
      while (grassMatrices.length < z.blades && attempts < z.blades * 4) {
        attempts++;
        const r = Math.sqrt(rng()) * z.radius;
        const a = rng() * Math.PI * 2;
        const x = z.cx + Math.cos(a) * r;
        const pz = z.cz + Math.sin(a) * r;
        if (this.isExcludedForGrass(x, pz, pads)) continue;
        const y = getTerrainHeight(x, pz);
        if (y < CONFIG.world.waterLevel + 0.18) continue;

        dummy.position.set(x, y - 0.03, pz);
        dummy.rotation.set((rng() - 0.5) * 0.14, rng() * Math.PI * 2, (rng() - 0.5) * 0.14);
        const s = 0.48 + rng() * 0.36;
        dummy.scale.set(s * 0.85, s * (0.68 + rng() * 0.35), s * 0.85);
        dummy.updateMatrix();
        grassMatrices.push(dummy.matrix.clone());

        color.copy(gShad).lerp(gSun, 0.38 + rng() * 0.62);
        grassColors.push(color.clone());
      }

      if (grassMatrices.length > 0) {
        const gMesh = new THREE.InstancedMesh(bladeGeom, grassMat, grassMatrices.length);
        for (let i = 0; i < grassMatrices.length; i++) {
          gMesh.setMatrixAt(i, grassMatrices[i]);
          gMesh.setColorAt(i, grassColors[i]);
        }
        gMesh.instanceMatrix.needsUpdate = true;
        if (gMesh.instanceColor) gMesh.instanceColor.needsUpdate = true;
        gMesh.receiveShadow = true;
        group.add(gMesh);
        this.grassMeshes.push(gMesh);
        this.grassBaseCounts.push(grassMatrices.length);
      }

      let fAttempts = 0;
      while (petalMatrices.length < z.flowers && fAttempts < z.flowers * 5) {
        fAttempts++;
        const r = Math.sqrt(rng()) * z.radius;
        const a = rng() * Math.PI * 2;
        const x = z.cx + Math.cos(a) * r;
        const pz = z.cz + Math.sin(a) * r;
        if (this.isExcludedForGrass(x, pz, pads)) continue;
        const y = getTerrainHeight(x, pz);
        if (y < CONFIG.world.waterLevel + 0.22) continue;

        dummy.position.set(x, y, pz);
        dummy.rotation.set(0, rng() * Math.PI * 2, 0);
        const s = 0.75 + rng() * 0.7;
        dummy.scale.set(s, s, s);
        dummy.updateMatrix();
        petalMatrices.push(dummy.matrix.clone());
        const patch = Math.sin(x * 0.29 + Math.sin(pz * 0.3)) * 1.6 + 1.6;
        petalColors.push(flowerPalette[Math.min(3, Math.floor(patch + rng() * 0.8))]);
      }

      if (petalMatrices.length > 0) {
        const pMesh = new THREE.InstancedMesh(petalGeom, petalMat, petalMatrices.length);
        for (let i = 0; i < petalMatrices.length; i++) {
          pMesh.setMatrixAt(i, petalMatrices[i]);
          pMesh.setColorAt(i, petalColors[i]);
        }
        pMesh.instanceMatrix.needsUpdate = true;
        if (pMesh.instanceColor) pMesh.instanceColor.needsUpdate = true;
        group.add(pMesh);
        this.flowerDensityMeshes.push(pMesh);
        this.flowerBaseCounts.push(petalMatrices.length);
      }

      // Quaternius modeled flower clusters (non-colliding rich foreground blooms)
      let mAttempts = 0;
      while (f3Matrices.length + f4Matrices.length < z.modeledFlowers && mAttempts < z.modeledFlowers * 5) {
        mAttempts++;
        const r = Math.sqrt(rng()) * z.radius;
        const a = rng() * Math.PI * 2;
        const x = z.cx + Math.cos(a) * r;
        const pz = z.cz + Math.sin(a) * r;
        if (this.isExcludedForGrass(x, pz, pads)) continue;
        const y = getTerrainHeight(x, pz);
        if (y < CONFIG.world.waterLevel + 0.22) continue;

        dummy.position.set(x, y - 0.02, pz);
        dummy.rotation.set(0, rng() * Math.PI * 2, 0);
        const s = 0.34 + rng() * 0.22;
        dummy.scale.set(s, s, s);
        dummy.updateMatrix();
        if (rng() < 0.5) f3Matrices.push(dummy.matrix.clone());
        else f4Matrices.push(dummy.matrix.clone());
      }

      if (f3Info && f3Matrices.length > 0) {
        const m3 = new THREE.InstancedMesh(f3Info.geom, f3Info.mat, f3Matrices.length);
        f3Matrices.forEach((mtx, i) => m3.setMatrixAt(i, mtx));
        m3.instanceMatrix.needsUpdate = true;
        group.add(m3);
        this.flowerDensityMeshes.push(m3);
        this.flowerBaseCounts.push(f3Matrices.length);
      }
      if (f4Info && f4Matrices.length > 0) {
        const m4 = new THREE.InstancedMesh(f4Info.geom, f4Info.mat, f4Matrices.length);
        f4Matrices.forEach((mtx, i) => m4.setMatrixAt(i, mtx));
        m4.instanceMatrix.needsUpdate = true;
        group.add(m4);
        this.flowerDensityMeshes.push(m4);
        this.flowerBaseCounts.push(f4Matrices.length);
      }
    }
  }

  private buildUnderstory(group: THREE.Group, assets: AssetBank): void {
    const random = mulberry32(1251);
    const local = new THREE.Object3D();
    const swathes = [
      { x: -127, z: -126, spread: 13, count: 35, model: 'fern' },
      { x: -86, z: -141, spread: 16, count: 29, model: 'fern' },
      { x: -114, z: -151, spread: 9, count: 42, model: 'mushroom' },
      { x: -119, z: -70, spread: 11, count: 19, model: 'fern' },
      { x: 110, z: 74, spread: 14, count: 40, model: 'fern' },
      { x: 128, z: 106, spread: 13, count: 26, model: 'fern' },
      { x: 73, z: 31, spread: 13, count: 22, model: 'fern' },
    ];
    for (const { x, z, spread, count, model } of swathes) {
      const template = this.extractFirstMeshGeometry(assets.flowers[model]);
      if (!template) continue;
      const batch = new THREE.InstancedMesh(template.geom, template.mat, count);
      let placed = 0;
      for (let i = 0; i < count * 3 && placed < count; i++) {
        const sx = x + (random() - 0.5) * spread * 2;
        const sz = z + (random() - 0.5) * spread * 2;
        const y = getTerrainHeight(sx, sz);
        if (getPathWeight(sx, sz) > 0.15 || y < CONFIG.world.waterLevel + 0.09) continue;
        local.position.set(sx, y - 0.033, sz);
        local.rotation.y = random() * Math.PI * 2;
        local.scale.setScalar((model === 'fern' ? 0.52 : 0.28) + random() * 0.48);
        local.updateMatrix();
        batch.setMatrixAt(placed++, local.matrix);
      }
      batch.count = placed;
      batch.receiveShadow = true;
      group.add(batch);
      this.flowerDensityMeshes.push(batch);
      this.flowerBaseCounts.push(placed);
    }
  }

  private scenicModel(template: THREE.Group, x: number, y: number, z: number, yaw: number, scale: number): void {
    const matrix = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z),
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,1,0), yaw),
      new THREE.Vector3(scale, scale, scale));
    template.updateWorldMatrix(true, true);
    template.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return;
      const material = child.material;
      const ids = Array.isArray(material) ? material.map((m) => m.id).join('.') : material.id;
      const id = `${Math.floor(x/40)},${Math.floor(z/40)}:${child.geometry.id}:${ids}`;
      let batch = this.scenic.get(id);
      if (!batch) {
        batch = { geometry: child.geometry, material, matrices: [] };
        this.scenic.set(id, batch);
      }
      batch.matrices.push(matrix.clone().multiply(child.matrixWorld));
    });
  }

  private buildTreesAndRocks(assets: AssetBank, physics: PhysicsRegistry, pads: BuildingPad[]): void {
    const rng = mulberry32(4207);

    const clusters: { x: number; z: number; radius: number; count: number; style: 'pine' | 'broad'; sliceable: boolean }[] = [
      { x: -130, z: -130, radius: 22, count: 23, style: 'pine', sliceable: false },
      { x: -104, z: -158, radius: 17, count: 17, style: 'pine', sliceable: false },
      { x: -77, z: -139, radius: 15, count: 11, style: 'pine', sliceable: false },
      { x: -69, z: -115, radius: 21, count: 8, style: 'broad', sliceable: false },
      { x: -110, z: -108, radius: 12, count: 4, style: 'broad', sliceable: true },
      { x: -45, z: 28, radius: 14, count: 5, style: 'broad', sliceable: true },
      { x: 42, z: -26, radius: 16, count: 6, style: 'broad', sliceable: true },
      { x: -38, z: -38, radius: 18, count: 7, style: 'broad', sliceable: true },
      { x: 126, z: 60, radius: 17, count: 6, style: 'broad', sliceable: true },
      { x: 64, z: -50, radius: 16, count: 4, style: 'pine', sliceable: true },
      { x: 132, z: -30, radius: 28, count: 11, style: 'pine', sliceable: false },
      { x: -125, z: 45, radius: 28, count: 11, style: 'pine', sliceable: false },
      { x: -145, z: -15, radius: 24, count: 9, style: 'broad', sliceable: false },
      { x: 22, z: 54, radius: 20, count: 7, style: 'broad', sliceable: true },
      { x: 32, z: -125, radius: 32, count: 13, style: 'pine', sliceable: false },
    ];

    const broadKeys = ['tree1', 'tree2', 'tree3', 'tree4'];
    const pineKeys = ['pine1', 'pine3'];
    const plant = (key: string, x: number, z: number, scale: number, yaw: number): void => {
      this.sliceableTrees.push({ key, x, z, scale, yaw, y: getTerrainHeight(x, z), sliceable: true });
    };
    plant('tree3', -94.5, 100, 2.85, 0.4);
    plant('tree2', -62, 112, 1.75, -0.2);
    plant('tree2', -13.3, 7.7, 1.41, -.9);
    plant('tree3', 10.8, -7.4, 1.32, .6);
    plant('tree1', -24.9, 9.8, 1.12, .2);
    plant('tree3', 33.4, 13.1, 1.13, 1.2);
    plant('tree2', 75.9, 91.8, 1.42, -1.5);
    for (const plot of FIELD_PLOTS) {
      if (plot.kind !== 'orchard') continue;
      for (let oz = -plot.size[1] / 2 + 2; oz < plot.size[1] / 2 - 1; oz += 4.5) {
        for (let ox = -plot.size[0] / 2 + 2; ox < plot.size[0] / 2; ox += 5) {
          const x = plot.center[0] + ox + (rng() - .5) * .35;
          const z = plot.center[1] + oz + (rng() - .5) * .45;
          if (getPathWeight(x,z) < .1 && !isInWaterZone(x,z)) plant('tree1', x, z, .82 + rng() * .19, rng() * 6.28);
        }
      }
    }
    const occupied = this.sliceableTrees.map(({ x, z }) => new THREE.Vector2(x, z));

    for (const c of clusters) {
      let placed = 0;
      let tries = 0;
      while (placed < c.count && tries < c.count * 5) {
        tries++;
        const r = Math.sqrt(rng()) * c.radius;
        const a = rng() * Math.PI * 2;
        const x = c.x + Math.cos(a) * r;
        const z = c.z + Math.sin(a) * r;

        if (isInWaterZone(x, z) || getPathWeight(x, z) > 0.1 || getRiverDistance(x, z) < 7.8) {
          continue;
        }
        if (Math.hypot(x - -85, z - 110) < 22) continue;
        if (Math.abs(x - VALLEY.cave.entrance[0]) < 10 && z < -119 && z > -151) continue;
        if (Math.hypot(x + 105, z + 135) < 10 || Math.hypot(x + 25, z + 145) < 15) continue;
        if (Math.hypot(x - 92, z - -72) < 28) continue;
        if (occupied.some((point) => Math.hypot(point.x - x, point.y - z) < 4.1)) continue;
        let onBuilding = false;
        for (const p of pads) {
          if (Math.hypot(x - p.x, z - p.z) < p.radius + 3.5) {
            onBuilding = true;
            break;
          }
        }
        if (onBuilding) continue;

        const y = getTerrainHeight(x, z);
        const key =
          c.style === 'pine'
            ? pineKeys[Math.floor(rng() * pineKeys.length)]
            : broadKeys[Math.floor(rng() * broadKeys.length)];
        const scale = key.startsWith('pine') ? 1.05 + rng() * 0.45 : 1.25 + rng() * 0.45;
        const yaw = rng() * Math.PI * 2;

        if (c.sliceable) {
          this.sliceableTrees.push({ x, y, z, yaw, scale, key, sliceable: true });
        } else {
          const tpl = assets.trees[key];
          if (tpl) {
            this.scenicModel(tpl, x, y - .12, z, yaw, scale);
            // Solid static trunk collider so background trees never allow clipping!
            physics.addStaticCylinder(x, y + 2.0, z, 2.0, 0.42 * scale);
          }
        }
        occupied.push(new THREE.Vector2(x, z));
        placed++;
      }
    }

    // Bushes (soft non-blocking or low decorative KayKit Forest bushes)
    const bushKeys = ['bush1', 'bush2', 'bush3'];
    for (let i = 0; i < 45; i++) {
      const x = -140 + rng() * 280;
      const z = -140 + rng() * 280;
      if (isInWaterZone(x, z) || getPathWeight(x, z) > 0.1 || getSquareWeight(x, z) > 0.1) continue;
      let onPad = false;
      for (const p of pads) {
        if (Math.hypot(x - p.x, z - p.z) < p.radius + 1.5) {
          onPad = true;
          break;
        }
      }
      if (onPad) continue;
      const key = bushKeys[Math.floor(rng() * bushKeys.length)];
      const tpl = assets.bushes[key];
      if (!tpl) continue;
      const y = getTerrainHeight(x, z);
      this.scenicModel(tpl, x, y - .05, z, rng() * Math.PI * 2, .9 + rng() * .6);
    }

    // Real KayKit Rocks with matching collisions (foreground sliceable, outer static colliders)
    const rockKeys = ['rock1a', 'rock1e', 'rock2a', 'rock3a'];
    const formations: [number, number, number, string][] = [
      [-95, 98, 1.8, 'rock1e'], [-97, 99.6, 1.25, 'rock3a'], [-69, 108, 1.55, 'rock2a'],
      [-31, -154, 2.9, 'rock2a'], [-35, -153, 1.9, 'rock1a'], [-14, -145, 2.6, 'rock1e'],
      [-10, -141, 1.7, 'rock3a'], [-22, -132, 1.6, 'rock2a'],
      [66, -151, 3.4, 'rock2a'], [64, -148, 2.2, 'rock1a'], [54, -150, 2.65, 'rock1e'],
      [84, 111, 1.75, 'rock1e'], [-123, -73, 1.8, 'rock2a'],
    ];
    for (const [x, z, scale, key] of formations) {
      this.sliceableRocks.push({ x, z, scale, key, y: getTerrainHeight(x, z), yaw: rng() * 6.28, sliceable: true });
    }
    for (let i = 0; i < 36; i++) {
      const alongRiver = i < 20;
      const x = alongRiver ? 54 + (rng() - 0.5) * 32 : -145 + rng() * 290;
      const z = alongRiver ? -145 + (i / 20) * 290 : -145 + rng() * 280;
      if (isInWaterZone(x,z) || getPathWeight(x, z) > 0.1 || Math.hypot(x, z) < 42) continue;
      const y = getTerrainHeight(x, z);
      const key = rockKeys[Math.floor(rng() * rockKeys.length)];
      const baseScale = key === 'rock2a' ? 2.2 : 1.3;
      const scale = baseScale + rng() * 1.1;
      const yaw = rng() * Math.PI * 2;
      const nearPlay = Math.hypot(x, z) < 120 || Math.hypot(x - 92, z - -72) < 40;

      if (nearPlay && i % 2 === 0) {
        this.sliceableRocks.push({ x, y, z, yaw, scale, key, sliceable: true });
      } else {
        const tpl = assets.rocks[key];
        if (tpl) {
          this.scenicModel(tpl, x, y - .10, z, yaw, scale);
          physics.addStaticCylinder(x, y + 0.55 * scale, z, 0.7 * scale, 0.75 * scale);
        }
      }
    }
  }

  /**
   * Spawn destructible/sliceable trees & boulders with authentic GLTF visual slicing + compound colliders.
   */
  public spawnDestructibles(physics: PhysicsRegistry): void {
    if (!this.assets) return;

    for (const t of this.sliceableTrees) {
      const tpl = this.assets.trees[t.key];
      if (!tpl) continue;
      const { assembly } = prepareVisualAssemblyFromObject(
        tpl,
        'wood',
        t.scale,
        true,
        'trunk_base_center'
      );
      const quat = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, t.yaw, 0));
      const spawnY = t.y - 0.1 - assembly.min.y;
      const treeEnt = physics.spawnVisualSliceable(
        assembly,
        'wood',
        new THREE.Vector3(t.x, spawnY, t.z),
        quat,
        undefined,
        undefined,
        false,
        true,
        undefined,
        undefined,
        'Tree'
      );
      if (treeEnt) physics.markAuthored(treeEnt, 'forest_tree', getOuterMaterialId('wood'));
    }

    for (const r of this.sliceableRocks) {
      const tpl = this.assets.rocks[r.key];
      if (!tpl) continue;
      const { assembly } = prepareVisualAssemblyFromObject(
        tpl,
        'concrete',
        r.scale,
        false,
        'bounds_center'
      );
      const quat = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, r.yaw, 0));
      const spawnY = r.y - 0.08 - assembly.min.y;
      const rockEnt = physics.spawnVisualSliceable(
        assembly,
        'concrete',
        new THREE.Vector3(r.x, spawnY, r.z),
        quat,
        undefined,
        undefined,
        false,
        true,
        undefined,
        undefined,
        'Boulder'
      );
      if (rockEnt) physics.markAuthored(rockEnt, 'valley_rock', getOuterMaterialId('concrete'));
    }
  }

  private splitCover(group: THREE.Group, meshes: THREE.InstancedMesh[]): THREE.InstancedMesh[] {
    const batches: THREE.InstancedMesh[] = [];
    for (const mesh of meshes) {
      const cells = new Map<string, number[]>();
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i,this.matrix);
        this.location.setFromMatrixPosition(this.matrix);
        const id = `${Math.floor(this.location.x / 27)},${Math.floor(this.location.z / 27)}`;
        const cell = cells.get(id);
        if (cell) cell.push(i);
        else cells.set(id,[i]);
      }
      for (const cell of cells.values()) {
        const batch = new THREE.InstancedMesh(mesh.geometry,mesh.material,cell.length);
        for (let j = 0; j < cell.length; j++) {
          mesh.getMatrixAt(cell[j],this.matrix);
          batch.setMatrixAt(j,this.matrix);
          if (mesh.instanceColor) {
            mesh.getColorAt(cell[j],this.color);
            batch.setColorAt(j,this.color);
          }
        }
        batch.receiveShadow = mesh.receiveShadow;
        batch.computeBoundingSphere();
        batch.boundingSphere!.radius += .5;
        group.add(batch);
        batches.push(batch);
      }
      mesh.removeFromParent();
      mesh.dispose();
    }
    return batches;
  }

  private buildShore(assets: AssetBank['shore']): void {
    const rng = mulberry32(6113);
    const [cx,cz] = VALLEY.lake.center;
    const [rx,rz] = VALLEY.lake.radii;
    for (const [heading, frequency] of [[.94,5],[2.16,7],[3.08,6],[4.58,8],[5.74,5]]) {
      for (let i = 0; i < frequency; i++) {
        const angle = heading + (rng()-.5)*.27;
        const radius = .83+rng()*.15;
        const x = cx+Math.cos(angle)*rx*radius,z = cz+Math.sin(angle)*rz*radius;
        const wet = waterAt(x,z);
        if (!wet || wet.depth < .025 || wet.depth > 1.1) continue;
        const model = i % 3 === 0 ? assets.rush : assets.lily;
        this.scenicModel(model,x,wet.surfaceY+.007,z,rng()*Math.PI*2,2.2+rng()*2);
      }
    }
    for (const [x,z,modelScale] of [[81,87,.65],[87,115,.81],[110,130,.78],[137,113,.76],
      [133,78,.7],[58,-142,1.25],[63,-143,.93],[65,-144,.8],[62,-138,.8],[70,-89,.81],[79,6,.70]]) {
      if (getPathWeight(x,z) > .21) continue;
      const model = rng()>.5 ? assets.rock1 : assets.rock2;
      const bounds = new THREE.Box3().setFromObject(model);
      this.scenicModel(model,x,getTerrainHeight(x,z)-bounds.min.y*modelScale-.18,z,rng()*6.28,modelScale);
    }
    for (const [x,z,angle] of [[121,61,.8],[123.6,62.8,.92],[126,64.3,1.12],[78.6,90,-.37],[79.8,92.9,-.51],[57.8,-140,.35]]) {
      const model = rng() > .56 ? assets.pathWide : assets.pathSmall;
      const y = getTerrainHeight(x,z);
      if (y < VALLEY.waterLevel+.05) continue;
      this.scenicModel(model,x,y-.026,z,angle,.62+rng()*.19);
    }
  }

  public prepareView(camera: THREE.Vector3, viewingDistance: number, visible: boolean): void {
    const previous = this.lastCoverView;
    if (previous && previous.visible === visible && previous.distance === viewingDistance &&
      previous.density === this.density && previous.camera.distanceToSquared(camera) < .35 ** 2) return;
    if (previous) {
      previous.camera.copy(camera);
      previous.visible = visible;
      previous.distance = viewingDistance;
      previous.density = this.density;
    } else {
      this.lastCoverView = { camera: camera.clone(), visible, distance: viewingDistance, density: this.density };
    }
    const end = Math.min(viewingDistance * .39,82);
    const thin = (meshes: THREE.InstancedMesh[], counts: number[], start: number, far: number) => {
      for (let i = 0; i < meshes.length; i++) {
        const mesh = meshes[i];
        const bounds = mesh.boundingSphere!;
        const distance = Math.max(0,bounds.center.distanceTo(camera)-bounds.radius*.39);
        const fade = 1 - THREE.MathUtils.smoothstep(distance,start,far);
        mesh.count = Math.min(counts[i],Math.round(counts[i]*this.density*fade));
        mesh.visible = visible && mesh.count > 0;
      }
    };
    thin(this.grassMeshes,this.grassBaseCounts,end*.43,end);
    thin(this.flowerDensityMeshes,this.flowerBaseCounts,end*.36,end*.93);
  }

  private lastCoverView?: { camera: THREE.Vector3; visible: boolean; distance: number; density: number };

  public applyQuality(preset: QualityPreset): void {
    this.density = QUALITY_PRESETS[preset].grassDensity;
  }

  public update(elapsedSec: number, wind: THREE.Vector3): void {
    this.windUniforms.uWind.value.copy(wind);
    this.windUniforms.uTime.value = elapsedSec;
  }

  public suppressCoverInRadius(cx: number, cz: number, radius: number,
    shouldSuppress?: (x: number, z: number) => boolean): void {
    const r2 = (radius + 0.35) ** 2;
    const all = [...this.grassMeshes, ...this.flowerDensityMeshes];
    for (const mesh of all) {
      const bs = mesh.boundingSphere;
      if (!bs) continue;
      const dxC = bs.center.x - cx;
      const dzC = bs.center.z - cz;
      const maxD = bs.radius + radius + 1.0;
      if (dxC * dxC + dzC * dzC > maxD * maxD) continue;

      if (!this.savedCoverMatrices.has(mesh)) {
        this.savedCoverMatrices.set(mesh, new Float32Array(mesh.instanceMatrix.array));
      }
      let touched = false;
      const count = mesh.instanceMatrix.count;
      for (let i = 0; i < count; i++) {
        mesh.getMatrixAt(i, this.matrix);
        this.location.setFromMatrixPosition(this.matrix);
        const dx = this.location.x - cx;
        const dz = this.location.z - cz;
        if (dx * dx + dz * dz <= r2 && (shouldSuppress?.(this.location.x, this.location.z) ?? true)) {
          this.zeroScaleMatrix.setPosition(this.location.x, this.location.y - 50, this.location.z);
          mesh.setMatrixAt(i, this.zeroScaleMatrix);
          touched = true;
        }
      }
      if (touched) mesh.instanceMatrix.needsUpdate = true;
    }
  }

  public restoreAllCover(): void {
    for (const [mesh, saved] of this.savedCoverMatrices.entries()) {
      (mesh.instanceMatrix.array as Float32Array).set(saved);
      mesh.instanceMatrix.needsUpdate = true;
    }
    this.savedCoverMatrices.clear();
  }

  public captureCoverCheckpoint() {
    return [...this.savedCoverMatrices].map(([mesh, baseline]) => ({
      mesh, baseline, matrices: (mesh.instanceMatrix.array as Float32Array).slice(),
    }));
  }

  public restoreCoverCheckpoint(snapshot: ReturnType<VegetationSystem['captureCoverCheckpoint']>): void {
    this.restoreAllCover();
    for (const { mesh, baseline, matrices } of snapshot) {
      this.savedCoverMatrices.set(mesh, baseline);
      (mesh.instanceMatrix.array as Float32Array).set(matrices);
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  public restoreCoverWhere(shouldRestore: (x: number, z: number) => boolean): void {
    for (const [mesh, saved] of this.savedCoverMatrices.entries()) {
      const positions = mesh.instanceMatrix.array as Float32Array;
      let touched = false;
      for (let i = 0; i < positions.length; i += 16) {
        if (positions[i] !== 0 || positions[i + 5] !== 0 || positions[i + 10] !== 0) continue;
        if (!shouldRestore(saved[i + 12], saved[i + 14])) continue;
        positions.set(saved.subarray(i, i + 16), i);
        touched = true;
      }
      if (touched) mesh.instanceMatrix.needsUpdate = true;
    }
  }
}
