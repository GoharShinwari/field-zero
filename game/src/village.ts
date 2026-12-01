import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { AssetBank } from './assetLoader';
import { CONFIG, PropMaterialKind } from './config';
import { getKindFromMaterialId, getMaterialLibrary, getOuterMaterialId, MaterialId } from './materials';
import { createColliderDescsForAssembly, prepareVisualAssemblyFromObject } from './meshSlicer';
import { PhysicsRegistry, SliceableEntity } from './physics';
import {
  createBoulderPoly,
  createBoxPoly,
  createPrismPoly,
  createWedgePoly,
} from './slicer';
import { getTerrainHeight } from './terrain';
import { BRIDGES, BUILDINGS, BuildingPlacement, REGIONS } from './worldLayout';

export class VillageBuilder {
  private physics: PhysicsRegistry;
  private assets: AssetBank;
  private decorGroup = new THREE.Group();
  private readonly staticVillage: RAPIER.Collider[] = [];
  private readonly generatedDecor = new Set<THREE.BufferGeometry>();
  private readonly decorCube = new THREE.BoxGeometry(1,1,1);
  private readonly fixedPartModels = new Map<string, THREE.Group>();
  private readonly lights: { light: THREE.PointLight; strength: number }[] = [];
  private readonly signs = new Map<string, THREE.MeshStandardMaterial>();
  private wheel?: THREE.Group;
  private readonly innSignMaterial: THREE.MeshStandardMaterial;
  private readonly hearthCoal = new THREE.MeshStandardMaterial({ color: 0x332720, roughness: .96 });
  private readonly ember = new THREE.MeshStandardMaterial({ color: 0xb85e31, emissive: 0xf68d35, emissiveIntensity: .62, roughness: .96 });

  constructor(scene: THREE.Scene, physics: PhysicsRegistry, assets: AssetBank) {
    this.physics = physics;
    this.assets = assets;
    scene.add(this.decorGroup);
    this.innSignMaterial = this.signMaterial('The Golden Hearth');
  }

  private signMaterial(name: string): THREE.MeshStandardMaterial {
    const cached = this.signs.get(name);
    if (cached) return cached;
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 156;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#283c32';
    ctx.fillRect(0, 0, 512, 156);
    ctx.strokeStyle = '#bb955a';
    ctx.lineWidth = 6;
    ctx.strokeRect(10, 10, 492, 136);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#f5dfaa';
    ctx.font = '42px Georgia';
    ctx.fillText(name, 256, 92, 455);
    const signMap = new THREE.CanvasTexture(canvas);
    signMap.colorSpace = THREE.SRGBColorSpace;
    const material = new THREE.MeshStandardMaterial({ map: signMap, roughness: 0.89 });
    this.signs.set(name, material);
    return material;
  }

  public clearDecor(): void {
    for (const collider of this.staticVillage) this.physics.world.removeCollider(collider, true);
    this.staticVillage.length = 0;
    this.decorGroup.clear();
    this.lights.length = 0;
    this.wheel = undefined;
    for (const geometry of this.generatedDecor) geometry.dispose();
    this.generatedDecor.clear();
  }

  private addStaticBox(...args: Parameters<PhysicsRegistry['addStaticBox']>): RAPIER.Collider {
    const collider = this.physics.protectCollider(this.physics.addStaticBox(...args), 'Protected Windmere ground surfacing');
    this.staticVillage.push(collider);
    return collider;
  }

  private ownDecoration(mesh: THREE.Mesh): void {
    this.generatedDecor.add(mesh.geometry);
    this.decorGroup.add(mesh);
  }

  private addThreshold(cx: number, cz: number, yaw: number, frontZ: number, width: number): void {
    const offset = new THREE.Vector3(0, 0, frontZ).applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    const x = cx + offset.x;
    const z = cz + offset.z;
    const outside = getTerrainHeight(x, z);
    const top = (outside + getTerrainHeight(cx, cz) + 0.35) * 0.5;
    this.spawnPart(width, 0.32, 0.83, 'concrete', MaterialId.COBBLESTONE, x, top - 0.16, z, yaw, 0, 0, true);
  }

  private spawnPart(
    w: number,
    h: number,
    d: number,
    kind: PropMaterialKind,
    matId: number,
    x: number,
    y: number,
    z: number,
    yaw = 0,
    pitch = 0,
    roll = 0,
    isFixed = true,
    supportNodeId?: string,
    label?: string
  ): SliceableEntity | null {
    const poly = createBoxPoly(w, h, d, matId);
    const quat = new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, yaw, roll, 'YXZ'));
    const entity = this.physics.spawnSliceable(
      poly,
      kind,
      new THREE.Vector3(x, y, z),
      quat,
      undefined,
      undefined,
      false,
      isFixed,
      supportNodeId,
      label
    );
    if (entity) this.physics.markAuthored(entity, supportNodeId ?? 'valley', matId);
    return entity;
  }

  private spawnLocalBox(
    cx: number,
    cy: number,
    cz: number,
    rotY: number,
    lx: number,
    ly: number,
    lz: number,
    w: number,
    h: number,
    d: number,
    kind: PropMaterialKind,
    matId: number,
    isFixed: boolean,
    supportNodeId?: string,
    localPitch = 0,
    localRoll = 0
  ): SliceableEntity | null {
    const p = new THREE.Vector3(lx, ly, lz).applyAxisAngle(new THREE.Vector3(0, 1, 0), rotY);
    return this.spawnPart(
      w,
      h,
      d,
      kind,
      matId,
      cx + p.x,
      cy + p.y,
      cz + p.z,
      rotY,
      localPitch,
      localRoll,
      isFixed,
      supportNodeId
    );
  }

  /**
   * Spawn a real KayKit/Quaternius GLTF model using the attribute-preserving visual slicing pipeline
   * and synchronized Rapier convex/compound colliders!
   */
  private spawnGltfSliceable(
    template: THREE.Group | undefined,
    kind: PropMaterialKind,
    matId: number,
    x: number,
    groundY: number,
    z: number,
    yaw = 0,
    scale = 1.0,
    isFixed = false,
    supportNodeId?: string,
    _shape: 'box' | 'prism' = 'box',
    label?: string
  ): SliceableEntity | null {
    if (!template) {
      return this.spawnPart(1.0, 1.0, 1.0, kind, matId, x, groundY + 0.5, z, yaw, 0, 0, isFixed, supportNodeId, label);
    }

    const { assembly } = prepareVisualAssemblyFromObject(
      template,
      kind,
      scale,
      false,
      'bounds_center'
    );
    const quat = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, 0));
    const spawnY = groundY - assembly.min.y;
    const entity = this.physics.spawnVisualSliceable(
      assembly,
      kind,
      new THREE.Vector3(x, spawnY, z),
      quat,
      undefined,
      undefined,
      false,
      isFixed,
      supportNodeId,
      undefined,
      label
    );
    if (entity) this.physics.markAuthored(entity, supportNodeId ?? 'props', matId);
    return entity;
  }

  private addDecorBox(
    parent: THREE.Group,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    mat: THREE.Material,
    rx = 0,
    ry = 0,
    rz = 0
  ): THREE.Mesh {
    const m = new THREE.Mesh(this.decorCube, mat);
    m.scale.set(w,h,d);
    m.position.set(x, y, z);
    m.rotation.set(rx, ry, rz);
    m.castShadow = true;
    m.receiveShadow = true;
    parent.add(m);
    return m;
  }

  private attachWindowDecor(
    wallEnt: SliceableEntity | null,
    lx: number,
    ly: number,
    lz: number,
    ry = 0,
    scale = 0.85
  ): void {
    if (!wallEnt) return;
    const winTpl = this.assets.village.window;
    const shutTpl = this.assets.village.shutters;
    if (winTpl) {
      const w = winTpl.clone();
      w.position.set(lx, ly, lz);
      w.rotation.y = ry;
      w.scale.setScalar(scale);
      this.physics.attachDecorToEntity(wallEnt, w);
    }
    if (shutTpl) {
      const s = shutTpl.clone();
      s.position.set(lx, ly, lz);
      s.rotation.y = ry;
      s.scale.setScalar(scale);
      this.physics.attachDecorToEntity(wallEnt, s);
    }
  }

  private spawnLocalFurniture(
    cx: number,
    floorTop: number,
    cz: number,
    yaw: number,
    lx: number,
    lz: number,
    modelKey: string,
    localYaw: number,
    scale = 0.72,
    kind: PropMaterialKind = 'wood'
  ): void {
    const p = new THREE.Vector3(lx, 0, lz).applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    const tpl = this.assets.furniture[modelKey];
    const matId = getOuterMaterialId(kind);
    const labels: Record<string, string> = {
      table: 'Wooden table',
      chair: 'Wooden chair',
      stool: 'Wooden stool',
      bed: 'Single bed',
      cabinet: 'Wooden cabinet',
    };
    this.spawnGltfSliceable(
      tpl,
      kind,
      matId,
      cx + p.x,
      floorTop,
      cz + p.z,
      yaw + localYaw,
      scale,
      false,
      undefined,
      'box',
      labels[modelKey]
    );
  }

  /**
   * Hero Cottage 1: Enterable timber-framed house with Quaternius PBR materials,
   * dependent architectural window trim, KayKit interior furniture, and full support graph.
   */
  private buildHeroCottage1(cx: number, cz: number, yaw: number): void {
    const groundY = getTerrainHeight(cx, cz);
    const idPrefix = 'hc1';

    this.physics.registerSupportNode(`${idPrefix}_left`, true);
    this.physics.registerSupportNode(`${idPrefix}_right`, true);
    this.physics.registerSupportNode(`${idPrefix}_back`, true);
    this.physics.registerSupportNode(`${idPrefix}_frontL`, true);
    this.physics.registerSupportNode(`${idPrefix}_frontR`, true);
    this.physics.registerSupportNode(`${idPrefix}_lintel`, false, [
      [`${idPrefix}_frontL`, `${idPrefix}_frontR`],
    ]);
    this.physics.registerSupportNode(`${idPrefix}_roofL`, false, [
      [`${idPrefix}_left`, `${idPrefix}_back`],
      [`${idPrefix}_left`, `${idPrefix}_lintel`],
    ]);
    this.physics.registerSupportNode(`${idPrefix}_roofR`, false, [
      [`${idPrefix}_right`, `${idPrefix}_back`],
      [`${idPrefix}_right`, `${idPrefix}_lintel`],
    ]);

    const mats = getMaterialLibrary();
    const g = new THREE.Group();
    g.position.set(cx, groundY, cz);
    g.rotation.y = yaw;
    this.addDecorBox(g, 0, 0.16, 0, 6.8, 0.36, 8.4, mats.trim);
    this.addDecorBox(g, 0, 0.35, 0, 6.2, 0.06, 7.8, mats.timberDark);
    this.addDecorBox(g, 0, 0.12, 4.35, 2.1, 0.24, 0.7, mats.trim);
    if (this.assets.village.doorframe) {
      const df = this.assets.village.doorframe.clone();
      df.position.set(0, 0.35, 3.85);
      df.scale.set(0.88, 0.88, 0.88);
      g.add(df);
    }
    this.decorGroup.add(g);

    const floorQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, 0));
    const floorOffset = new THREE.Vector3(0, 0.18, 0).applyQuaternion(floorQ);
    this.physics.tagPhaseSurface(this.addStaticBox(
      cx + floorOffset.x,
      groundY + floorOffset.y,
      cz + floorOffset.z,
      3.4,
      0.19,
      4.2,
      0.85,
      0.02,
      yaw
    ), true, g);

    const floorTop = groundY + 0.36;
    this.addThreshold(cx, cz, yaw, 4.54, 2.05);
    const wallH = 2.95;

    const wL1 = this.spawnLocalBox(cx, floorTop, cz, yaw, -3.0, wallH * 0.5, -1.9, 0.36, wallH, 3.9, 'concrete', MaterialId.PLASTER, true, `${idPrefix}_left`);
    const wL2 = this.spawnLocalBox(cx, floorTop, cz, yaw, -3.0, wallH * 0.5, 1.9, 0.36, wallH, 3.9, 'concrete', MaterialId.PLASTER, true, `${idPrefix}_left`);
    this.attachWindowDecor(wL1, -0.22, 0.15, 0, -Math.PI * 0.5);
    this.attachWindowDecor(wL2, -0.22, 0.15, 0, -Math.PI * 0.5);
    this.spawnLocalBox(cx, floorTop, cz, yaw, -3.0, wallH + 0.12, 0, 0.44, 0.24, 8.0, 'wood', MaterialId.WOOD, true, `${idPrefix}_left`);

    const wR1 = this.spawnLocalBox(cx, floorTop, cz, yaw, 3.0, wallH * 0.5, -1.9, 0.36, wallH, 3.9, 'concrete', MaterialId.PLASTER, true, `${idPrefix}_right`);
    this.attachWindowDecor(wR1, 0.22, 0.15, 0, Math.PI * 0.5);
    // Open window on square-facing right wall (z = +1.9): sill + lintel + jambs allow sightline blink inside
    this.spawnLocalBox(cx, floorTop, cz, yaw, 3.0, 0.52, 1.9, 0.36, 1.04, 3.85, 'concrete', MaterialId.PLASTER, true, `${idPrefix}_right`);
    this.spawnLocalBox(cx, floorTop, cz, yaw, 3.0, wallH - 0.42, 1.9, 0.36, 0.84, 3.85, 'concrete', MaterialId.PLASTER, true, `${idPrefix}_right`);
    this.spawnLocalBox(cx, floorTop, cz, yaw, 3.0, 1.58, 0.55, 0.36, 1.08, 1.15, 'concrete', MaterialId.PLASTER, true, `${idPrefix}_right`);
    const wR2Jamb = this.spawnLocalBox(cx, floorTop, cz, yaw, 3.0, 1.58, 3.25, 0.36, 1.08, 1.2, 'concrete', MaterialId.PLASTER, true, `${idPrefix}_right`);
    if (wR2Jamb && this.assets.village.shutters) {
      const sh = this.assets.village.shutters.clone();
      sh.position.set(0.22, -0.05, -1.35);
      sh.rotation.y = Math.PI * 0.5;
      sh.scale.setScalar(0.85);
      this.physics.attachDecorToEntity(wR2Jamb, sh);
    }
    this.spawnLocalBox(cx, floorTop, cz, yaw, 3.0, wallH + 0.12, 0, 0.44, 0.24, 8.0, 'wood', MaterialId.WOOD, true, `${idPrefix}_right`);

    this.spawnLocalBox(cx, floorTop, cz, yaw, 0, wallH * 0.5, -3.85, 5.7, wallH, 0.36, 'concrete', MaterialId.PLASTER, true, `${idPrefix}_back`);
    this.spawnLocalBox(cx, floorTop, cz, yaw, -1.9, wallH * 0.5, 3.85, 1.9, wallH, 0.36, 'concrete', MaterialId.PLASTER, true, `${idPrefix}_frontL`);
    this.spawnLocalBox(cx, floorTop, cz, yaw, 1.9, wallH * 0.5, 3.85, 1.9, wallH, 0.36, 'concrete', MaterialId.PLASTER, true, `${idPrefix}_frontR`);
    this.spawnLocalBox(cx, floorTop, cz, yaw, 0, 2.75, 3.85, 2.1, 0.72, 0.4, 'wood', MaterialId.WOOD, true, `${idPrefix}_lintel`);

    const roofY = floorTop + wallH + 1.05;
    this.spawnLocalBox(cx, roofY, cz, yaw, -1.75, 0, 0, 4.15, 0.28, 8.7, 'wood', MaterialId.ROOF_TILE, true, `${idPrefix}_roofL`, 0, 0.54);
    this.spawnLocalBox(cx, roofY, cz, yaw, 1.75, 0, 0, 4.15, 0.28, 8.7, 'wood', MaterialId.ROOF_TILE, true, `${idPrefix}_roofR`, 0, -0.54);
    this.spawnLocalBox(cx, roofY, cz, yaw, 0, 1.06, 0, 0.38, 0.32, 8.8, 'wood', MaterialId.WOOD, true, `${idPrefix}_roofL`);

    // KayKit interior furniture (destructible & physical!)
    this.spawnLocalFurniture(cx, floorTop, cz, yaw, 0, -0.8, 'table', 0, 0.65);
    this.spawnLocalFurniture(cx, floorTop, cz, yaw, -0.6, 0.15, 'chair', Math.PI, 0.7);
    this.spawnLocalFurniture(cx, floorTop, cz, yaw, 0.6, 0.15, 'stool', 0, 0.7);
    this.spawnLocalFurniture(cx, floorTop, cz, yaw, -1.9, -2.6, 'cabinet', Math.PI * 0.5, 0.7);
  }

  /**
   * Hero Cottage 2: Enterable stone bakery with destructible front porch awning + KayKit furniture.
   */
  private buildHeroCottage2(cx: number, cz: number, yaw: number): void {
    const groundY = getTerrainHeight(cx, cz);
    const idPrefix = 'hc2';

    this.physics.registerSupportNode(`${idPrefix}_left`, true);
    this.physics.registerSupportNode(`${idPrefix}_right`, true);
    this.physics.registerSupportNode(`${idPrefix}_back`, true);
    this.physics.registerSupportNode(`${idPrefix}_frontL`, true);
    this.physics.registerSupportNode(`${idPrefix}_frontR`, true);
    this.physics.registerSupportNode(`${idPrefix}_postL`, true);
    this.physics.registerSupportNode(`${idPrefix}_postR`, true);
    this.physics.registerSupportNode(`${idPrefix}_porchRoof`, false, [
      [`${idPrefix}_postL`, `${idPrefix}_postR`],
    ]);
    this.physics.registerSupportNode(`${idPrefix}_roofL`, false, [
      [`${idPrefix}_left`, `${idPrefix}_back`],
      [`${idPrefix}_left`, `${idPrefix}_frontL`],
    ]);
    this.physics.registerSupportNode(`${idPrefix}_roofR`, false, [
      [`${idPrefix}_right`, `${idPrefix}_back`],
      [`${idPrefix}_right`, `${idPrefix}_frontR`],
    ]);

    const mats = getMaterialLibrary();
    const g = new THREE.Group();
    g.position.set(cx, groundY, cz);
    g.rotation.y = yaw;
    this.addDecorBox(g, 0, 0.16, 0, 7.2, 0.36, 7.8, mats.trim);
    this.addDecorBox(g, 0, 0.35, 0, 6.6, 0.06, 7.2, mats.cobblePaving);
    this.decorGroup.add(g);

    const floorQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, 0));
    const floorOffset = new THREE.Vector3(0, 0.18, 0).applyQuaternion(floorQ);
    this.physics.tagPhaseSurface(this.addStaticBox(
      cx + floorOffset.x,
      groundY + floorOffset.y,
      cz + floorOffset.z,
      3.6,
      0.19,
      3.9,
      0.85,
      0.02,
      yaw
    ), true, g);

    const floorTop = groundY + 0.36;
    this.addThreshold(cx, cz, yaw, 4.21, 2.25);
    const wallH = 3.0;

    // Sliceable stone chimney
    this.spawnLocalBox(cx, floorTop, cz, yaw, -3.75, 2.7, -1.6, 1.0, 5.4, 1.1, 'concrete', MaterialId.COBBLESTONE, true);

    const wL = this.spawnLocalBox(cx, floorTop, cz, yaw, -3.2, wallH * 0.5, 0, 0.38, wallH, 7.2, 'concrete', MaterialId.CONCRETE, true, `${idPrefix}_left`);
    const wR = this.spawnLocalBox(cx, floorTop, cz, yaw, 3.2, wallH * 0.5, 0, 0.38, wallH, 7.2, 'concrete', MaterialId.CONCRETE, true, `${idPrefix}_right`);
    this.attachWindowDecor(wL, -0.24, 0.15, 0.8, -Math.PI * 0.5);
    this.attachWindowDecor(wR, 0.24, 0.15, 0, Math.PI * 0.5);

    this.spawnLocalBox(cx, floorTop, cz, yaw, 0, wallH * 0.5, -3.45, 6.1, wallH, 0.38, 'concrete', MaterialId.CONCRETE, true, `${idPrefix}_back`);
    this.spawnLocalBox(cx, floorTop, cz, yaw, -2.05, wallH * 0.5, 3.45, 2.0, wallH, 0.38, 'concrete', MaterialId.CONCRETE, true, `${idPrefix}_frontL`);
    this.spawnLocalBox(cx, floorTop, cz, yaw, 2.05, wallH * 0.5, 3.45, 2.0, wallH, 0.38, 'concrete', MaterialId.CONCRETE, true, `${idPrefix}_frontR`);
    this.spawnLocalBox(cx, floorTop, cz, yaw, 0, 2.75, 3.45, 2.2, 0.68, 0.42, 'wood', MaterialId.WOOD, true, `${idPrefix}_frontL`);

    this.spawnLocalBox(cx, floorTop, cz, yaw, -2.3, 1.35, 5.1, 0.28, 2.7, 0.28, 'wood', MaterialId.WOOD, true, `${idPrefix}_postL`);
    this.spawnLocalBox(cx, floorTop, cz, yaw, 2.3, 1.35, 5.1, 0.28, 2.7, 0.28, 'wood', MaterialId.WOOD, true, `${idPrefix}_postR`);
    this.spawnLocalBox(cx, floorTop, cz, yaw, 0, 2.85, 4.4, 5.4, 0.22, 2.1, 'wood', MaterialId.ROOF_TILE, true, `${idPrefix}_porchRoof`, 0.22, 0);

    const roofY = floorTop + wallH + 1.08;
    this.spawnLocalBox(cx, roofY, cz, yaw, -1.85, 0, 0, 4.35, 0.28, 8.1, 'wood', MaterialId.ROOF_TILE, true, `${idPrefix}_roofL`, 0, 0.54);
    this.spawnLocalBox(cx, roofY, cz, yaw, 1.85, 0, 0, 4.35, 0.28, 8.1, 'wood', MaterialId.ROOF_TILE, true, `${idPrefix}_roofR`, 0, -0.54);

    // Interior furniture & barrels
    this.spawnLocalFurniture(cx, floorTop, cz, yaw, 1.3, -1.7, 'table', Math.PI * 0.5, 0.72);
    this.spawnLocalFurniture(cx, floorTop, cz, yaw, -1.6, -2.1, 'bed', 0, 0.68);
  }

  /**
   * The Golden Hearth Inn — large two-story enterable tavern, 100% sliceable modular walls & roof!
   */
  private buildInn(cx: number, cz: number, yaw: number): void {
    const groundY = getTerrainHeight(cx, cz);
    const mats = getMaterialLibrary();
    const idPrefix = 'inn';

    this.physics.registerSupportNode(`${idPrefix}_walls`, true);
    this.physics.registerSupportNode(`${idPrefix}_upper`, false, [[`${idPrefix}_walls`]]);
    this.physics.registerSupportNode(`${idPrefix}_roof`, false, [[`${idPrefix}_upper`]]);

    const g = new THREE.Group();
    g.position.set(cx, groundY, cz);
    g.rotation.y = yaw;
    this.addDecorBox(g, 0, 0.18, 0, 10.6, 0.36, 9.4, mats.trim);
    this.addDecorBox(g, 0, 0.35, 0, 9.6, 0.06, 8.6, mats.timberDark);
    this.decorGroup.add(g);

    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, 0));
    const floorOff = new THREE.Vector3(0, 0.18, 0).applyQuaternion(q);
    this.physics.tagPhaseSurface(this.addStaticBox(
      cx + floorOff.x,
      groundY + floorOff.y,
      cz + floorOff.z,
      5.3,
      0.19,
      4.7,
      0.85,
      0.02,
      yaw
    ), true, g);

    const floorTop = groundY + 0.36;
    this.addThreshold(cx, cz, yaw, 5.04, 3.1);
    const h1 = 3.1;
    // Sliceable ground walls
    this.spawnLocalBox(cx, floorTop, cz, yaw, -4.8, h1 * 0.5, 0, 0.45, h1, 8.8, 'concrete', MaterialId.CONCRETE, true, `${idPrefix}_walls`);
    this.spawnLocalBox(cx, floorTop, cz, yaw, 4.8, h1 * 0.5, 0, 0.45, h1, 8.8, 'concrete', MaterialId.CONCRETE, true, `${idPrefix}_walls`);
    this.spawnLocalBox(cx, floorTop, cz, yaw, 0, h1 * 0.5, -4.25, 9.2, h1, 0.45, 'concrete', MaterialId.CONCRETE, true, `${idPrefix}_walls`);
    this.spawnLocalBox(cx, floorTop, cz, yaw, -3.1, h1 * 0.5, 4.25, 3.0, h1, 0.45, 'concrete', MaterialId.CONCRETE, true, `${idPrefix}_walls`);
    const entryWall = this.spawnLocalBox(cx, floorTop, cz, yaw, 3.1, h1 * 0.5, 4.25, 3.0, h1, 0.45, 'concrete', MaterialId.CONCRETE, true, `${idPrefix}_walls`);
    if (entryWall) {
      const sign = new THREE.Mesh(new THREE.PlaneGeometry(2.1, 0.64), this.innSignMaterial);
      sign.position.set(0.06, 0.7, 0.254);
      this.physics.attachDecorToEntity(entryWall, sign);
      sign.geometry.dispose();
    }

    // Second floor deck + sliceable upper plaster walls, open upstairs window & balcony
    const upperY = floorTop + h1;
    for (const [x, z, w, d] of [[1.12,0,7.96,9.2],[-4.75,0,.7,9.2],[-3.64,3.99,1.52,1.22],[-3.64,-3.15,1.52,2.9]]) {
      this.physics.tagPhaseDeck(this.spawnLocalBox(cx, upperY, cz, yaw, x, .15, z, w, .3, d, 'wood', MaterialId.WOOD, true, `${idPrefix}_upper`));
    }
    this.stairRun(cx, floorTop, cz, yaw, -3.64, 3.42, 5.15, 3.4, 1.52, mats.timberDark);
    const furnishing = new THREE.Group();
    furnishing.position.set(cx, floorTop, cz);
    furnishing.rotation.y = yaw;
    this.addDecorBox(furnishing, 1.6, .035, .4, 3.2, .035, 3.7, this.fabric);
    this.fixedPart(furnishing, 2.5, .54, -3.67, 3.5, 1.08, .95, mats.timberDark, true);
    this.fixedPart(furnishing, -.7, .68, -3.83, 1.55, 1.36, .87, mats.trim);
    this.addDecorBox(furnishing, -.7, .43, -3.381, 1.06, .64, .035, this.hearthCoal);
    this.addDecorBox(furnishing, -.7, .78, -3.28, 1.23, .15, .29, mats.timberDark);
    for (let i = 0; i < 5; i++) {
      const x = -.7 + (i - 2) * .155;
      this.addDecorBox(furnishing, x, .22 + i % 2 * .04, -3.31, .32, .075, .14, this.hearthCoal, 0, i * .63);
      this.addDecorBox(furnishing, x, .29 + i % 3 * .037, -3.24, .13, .09 + i % 3 * .06, .035,
        this.ember, 0, .11, .15 - i * .08);
    }
    this.lightAt(furnishing, -.7, .75, -3, 13, 6);
    this.decorGroup.add(furnishing);
    const uFrontLeft = this.spawnLocalBox(cx, upperY + 0.3, cz, yaw, -1.42, 1.35, 4.4, 6.94, 2.7, 0.38, 'concrete', MaterialId.PLASTER, true, `${idPrefix}_upper`);
    this.attachWindowDecor(uFrontLeft, -0.85, 0.1, 0.24, 0, 0.9);
    // Full-height opening to the balcony, with a real continuous deck across the threshold.
    this.spawnLocalBox(cx, upperY + .3, cz, yaw, 4.18, 1.35, 4.4, 1.52, 2.7, .38, 'concrete', MaterialId.PLASTER, true, 'inn_upper');
    this.spawnLocalBox(cx, upperY + .3, cz, yaw, 2.73, 2.51, 4.4, 1.44, .38, .4, 'wood', MaterialId.WOOD, true, 'inn_upper');
    this.physics.tagPhaseDeck(this.spawnLocalBox(cx, upperY, cz, yaw, 2.72, .15, 5.27, 3.5, .3, 1.65, 'wood', MaterialId.WOOD, true, 'inn_upper'));
    this.spawnLocalBox(cx, upperY + .3, cz, yaw, 3.22, .46, 6.02, 2.46, .92, .14, 'wood', MaterialId.WOOD, true, 'inn_upper');

    this.spawnLocalBox(cx, upperY + 0.3, cz, yaw, 0, 1.35, -4.4, 9.8, 2.7, 0.38, 'concrete', MaterialId.PLASTER, true, `${idPrefix}_upper`);
    this.spawnLocalBox(cx, upperY + 0.3, cz, yaw, -4.9, 1.35, 0, 0.38, 2.7, 8.6, 'concrete', MaterialId.PLASTER, true, `${idPrefix}_upper`);
    this.spawnLocalBox(cx, upperY + 0.3, cz, yaw, 4.9, 1.35, 0, 0.38, 2.7, 8.6, 'concrete', MaterialId.PLASTER, true, `${idPrefix}_upper`);

    const roofY = groundY + 7.5;
    this.spawnLocalBox(cx, roofY, cz, yaw, -2.75, 0, 0, 6.2, 0.32, 10.2, 'wood', MaterialId.ROOF_SLATE, true, `${idPrefix}_roof`, 0, 0.48);
    this.spawnLocalBox(cx, roofY, cz, yaw, 2.75, 0, 0, 6.2, 0.32, 10.2, 'wood', MaterialId.ROOF_SLATE, true, `${idPrefix}_roof`, 0, -0.48);
    for (const side of [-1, 1]) {
      const lx = side * 1.6;
      for (const lz of [-4.4, 4.4]) {
        const off = new THREE.Vector3(lx, 0, lz).applyQuaternion(q);
        const gable = createWedgePoly(.32, 2.19, 4.8, MaterialId.PLASTER);
        const rotation = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw + side * Math.PI / 2);
        const member = this.physics.spawnSliceable(gable, 'concrete',
          new THREE.Vector3(cx + off.x, groundY + 7.18, cz + off.z), rotation,
          undefined, undefined, false, true, 'inn_upper');
        if (member) this.physics.markAuthored(member, 'inn.gable', MaterialId.PLASTER);
      }
    }
    this.spawnLocalBox(cx, floorTop, cz, yaw, -.7, 5.34, -4.06, 1.15, 6.65, 1.15,
      'concrete', MaterialId.CONCRETE, true, 'inn_walls');

    // Tavern ground & upstairs interior furniture
    this.spawnLocalFurniture(cx, floorTop, cz, yaw, -2.0, -1.2, 'table', 0, 0.68);
    this.spawnLocalFurniture(cx, floorTop, cz, yaw, 2.0, -1.4, 'table', 0, 0.68);
    this.spawnLocalFurniture(cx, floorTop, cz, yaw, -2.0, 0.1, 'stool', 0, 0.72);
    this.spawnLocalFurniture(cx, floorTop, cz, yaw, 2.0, -0.1, 'chair', Math.PI, 0.72);
    this.spawnLocalFurniture(cx, upperY + 0.3, cz, yaw, -2.1, -1.6, 'bed', 0, 0.7);
    this.spawnLocalFurniture(cx, upperY + 0.3, cz, yaw, 1.8, -0.4, 'table', Math.PI * 0.5, 0.65);
    this.spawnLocalFurniture(cx, upperY + 0.3, cz, yaw, 2.9, -1.5, 'chair', 0, 0.72);
    // Movable crate on the open upstairs balcony for rooftop/balcony swaps
    const balc = new THREE.Vector3(4.02, 0, 5.46).applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    this.spawnGltfSliceable(this.assets.props.crate, 'wood', MaterialId.WOOD, cx + balc.x, upperY + .3, cz + balc.z, yaw, .78, false, undefined, 'box', 'Wooden crate');
  }

  /**
   * Stone Watchtower — solid stone plinth + sliceable octagonal shaft, battlements, lookout posts & roof!
   */
  private buildWatchtower(cx: number, cz: number): void {
    const groundY = getTerrainHeight(cx, cz);
    const mats = getMaterialLibrary();

    this.physics.registerSupportNode('wt_plinth', true);
    this.physics.registerSupportNode('wt_shaft', false, [['wt_plinth']]);
    this.physics.registerSupportNode('wt_belfry', false, [['wt_shaft']]);

    // The fitted plinth stays fixed until a cut dislodges the shaft and belfry.
    const plinth = new THREE.Mesh(new THREE.CylinderGeometry(3.4, 3.8, 1.1, 8), mats.trim);
    const plinthAssembly = prepareVisualAssemblyFromObject(plinth, 'concrete').assembly;
    this.generatedDecor.add(plinth.geometry);
    const base = this.physics.spawnVisualSliceable(plinthAssembly, 'concrete', new THREE.Vector3(cx, groundY + .55, cz),
      new THREE.Quaternion(), undefined, undefined, false, true, 'wt_plinth',
      [RAPIER.ColliderDesc.cylinder(.55, 3.5).setFriction(.85)], 'Watchtower plinth');
    if (base) {
      this.physics.markAuthored(base, 'watchtower', MaterialId.COBBLESTONE);
      this.physics.tagPhaseDeck(base);
    }

    // Sliceable upper stone tower shaft!
    const shaftPoly = createPrismPoly(2.7, 8.6, 8, MaterialId.COBBLESTONE);
    const shaft = this.physics.spawnSliceable(
      shaftPoly,
      'concrete',
      new THREE.Vector3(cx, groundY + 5.4, cz),
      new THREE.Quaternion(),
      undefined,
      undefined,
      false,
      true,
      'wt_shaft'
    );
    if (shaft) {
      const pennant = this.assets.ruins.banner.clone();
      pennant.position.set(-0.14, -2.0, 2.11);
      pennant.scale.setScalar(1.23);
      this.physics.attachDecorToEntity(shaft, pennant);
    }

    // Mid-shaft stone lookout perch on plaza-facing side + movable barrel anchor
    this.physics.tagPhaseDeck(this.spawnPart(2.6, 0.34, 1.8, 'concrete', MaterialId.COBBLESTONE, cx, groundY + 5.3, cz + 2.55, 0, 0, 0, true, 'wt_shaft'));
    this.spawnGltfSliceable(this.assets.props.barrel, 'wood', MaterialId.WOOD, cx + 0.45, groundY + 5.47, cz + 2.6, 0.2, 0.85, false, undefined, 'box', 'Wooden barrel');

    // Sliceable timber belfry posts & conical/pitched lookout roof
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI * 0.25;
      this.spawnPart(0.36, 3.0, 0.36, 'wood', MaterialId.WOOD, cx + Math.cos(a) * 1.9, groundY + 11.2, cz + Math.sin(a) * 1.9, 0, 0, 0, true, 'wt_belfry');
    }
    this.physics.tagPhaseDeck(this.spawnPart(4.8, 0.32, 4.8, 'wood', MaterialId.WOOD, cx, groundY + 9.76, cz, 0, 0, 0, true, 'wt_belfry'));
    this.spawnGltfSliceable(this.assets.props.crate, 'wood', MaterialId.WOOD, cx - 0.85, groundY + 9.92, cz + 0.75, 0.3, 0.82, false, undefined, 'box', 'Wooden crate');
    for (const side of [-1, 1]) {
      this.physics.tagPhaseDeck(this.spawnPart(3.0, 0.22, 5.08, 'wood', MaterialId.ROOF_SLATE,
        cx + side * 1.23, groundY + 13.45, cz, 0, 0, -side * 0.52, true, 'wt_belfry'));
      this.spawnPart(4.54, 0.14, 0.15, 'wood', MaterialId.WOOD,
        cx, groundY + 10.71, cz + side * 2.19, 0, 0, 0, true, 'wt_belfry');
    }
    this.spawnPart(0.18, 0.23, 5.22, 'wood', MaterialId.WOOD,
      cx, groundY + 14.24, cz, 0, 0, 0, true, 'wt_belfry');
    const stairs = new THREE.Group();
    stairs.position.set(cx, groundY, cz);
    this.decorGroup.add(stairs);
    const rise = 2.48, run = 6.55;
    for (let i = 0; i < 4; i++) {
      const reverse = i % 2 === 1;
      const x = reverse ? -5.17 : 3.7;
      this.stairRun(cx, groundY + i * rise, cz, reverse ? Math.PI : 0, x, run / 2,
        run, rise, 1.42, mats.timberDark);
      const z = (reverse ? 1 : -1) * (run / 2 + .63);
      const finish = (i + 1) * rise;
      this.fixedPart(stairs, 4.46, finish - .12, z, 3.08, .24, 1.35, mats.timberDark, true);
      this.fixedPart(stairs, 4.46, finish + .46, z + (reverse ? .65 : -.65), 3.08, .16, .14, mats.timberDark);
    }
    this.fixedPart(stairs, 3.17, 9.8, 2.83, 2.72, .24, 1.25, mats.timberDark, true);
    this.fixedPart(stairs, 2.27, 9.8, 2.22, 1.28, .24, 1.15, mats.timberDark, true);
  }

  private readonly fabric = new THREE.MeshStandardMaterial({ color: 0x74483b, roughness: 1, side: THREE.DoubleSide });

  private lightAt(g: THREE.Group, x: number, y: number, z: number, strength: number, radius: number): void {
    const light = new THREE.PointLight(0xffb76d, 0, radius, 2);
    light.position.set(x, y, z);
    g.add(light);
    this.lights.push({ light, strength });
  }

  private fixedPart(g: THREE.Group, x: number, y: number, z: number, w: number, h: number, d: number,
    material: THREE.Material, support = false, roll = 0, pitch = 0, node?: string, label?: string): SliceableEntity | null {
    const mats = getMaterialLibrary();
    const authored = mats.sliceable.indexOf(material as typeof mats.sliceable[number]);
    const materialId = authored >= 0 ? authored : material === mats.timberDark ? MaterialId.WOOD : MaterialId.COBBLESTONE;
    const kind = getKindFromMaterialId(materialId);
    const key = `${material.uuid}:${w}:${h}:${d}`;
    let model = this.fixedPartModels.get(key);
    if (!model) {
      const mesh = new THREE.Mesh(this.decorCube, material);
      mesh.scale.set(w, h, d);
      model = new THREE.Group();
      model.add(mesh);
      this.fixedPartModels.set(key, model);
    }
    const { assembly } = prepareVisualAssemblyFromObject(model, kind);
    const pos = g.localToWorld(new THREE.Vector3(x, y, z));
    const rotation = new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, 0, roll))
      .premultiply(g.getWorldQuaternion(new THREE.Quaternion()));
    const desc = RAPIER.ColliderDesc.cuboid(w / 2, h / 2, d / 2)
      .setFriction(.85).setDensity(CONFIG.materials[kind].density);
    const entity = this.physics.spawnVisualSliceable(assembly, kind, pos, rotation, undefined, undefined,
      false, true, node, [desc], label ?? (kind === 'wood' ? 'Windmere timber part' : 'Windmere masonry'));
    if (entity) {
      this.physics.markAuthored(entity, 'valley', materialId);
      if (support) this.physics.tagPhaseDeck(entity);
    }
    return entity;
  }

  private bindDecor(entity: SliceableEntity | null, object: THREE.Object3D): void {
    if (!entity) return;
    object.updateWorldMatrix(true, false);
    const bodyMatrix = new THREE.Matrix4().compose(entity.currPos, entity.currQuat, new THREE.Vector3(1, 1, 1));
    const local = bodyMatrix.invert().multiply(object.matrixWorld);
    object.removeFromParent();
    local.decompose(object.position, object.quaternion, object.scale);
    this.physics.attachDecorToEntity(entity, object);
  }

  private stairRun(cx: number, cy: number, cz: number, yaw: number, x: number, start: number,
    run: number, rise: number, width: number, material: THREE.Material): void {
    const g = new THREE.Group();
    g.position.set(cx, cy, cz);
    g.rotation.y = yaw;
    this.decorGroup.add(g);
    const count = Math.ceil(Math.abs(rise) / .19);
    const riser = rise / count, tread = run / count;
    const outline = new THREE.Shape();
    outline.moveTo(0, -.23);
    outline.lineTo(0, 0);
    for (let i = 0; i < count; i++) {
      outline.lineTo(tread * i, riser * (i + 1));
      outline.lineTo(tread * (i + 1), riser * (i + 1));
    }
    outline.lineTo(run, rise - .23);
    outline.closePath();
    const geom = new THREE.ExtrudeGeometry(outline, { depth: width, bevelEnabled: false });
    geom.rotateY(Math.PI / 2);
    const mesh = new THREE.Mesh(geom, material);
    mesh.position.set(x - width / 2, 0, start);
    mesh.castShadow = mesh.receiveShadow = true;
    this.generatedDecor.add(geom);
    g.add(mesh);
    const angle = Math.atan2(rise, run);
    const local = new THREE.Vector3(x, rise / 2 - .105, start - run / 2).applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(angle, yaw, 0, 'YXZ'));
    const collider = this.physics.world.createCollider(RAPIER.ColliderDesc.cuboid(width / 2, .105, Math.hypot(run, rise) / 2)
      .setTranslation(cx + local.x, cy + local.y, cz + local.z).setRotation(q).setFriction(.9));
    this.staticVillage.push(collider);
    this.physics.tagPhaseSurface(this.physics.protectCollider(collider, 'Protected Windmere stair traversal ramp'), true, mesh);
  }

  private buildWayside(b: BuildingPlacement): void {
    const { x, z, width: w, depth: d, yaw, style, id } = b;
    const y = getTerrainHeight(x, z);
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.rotation.y = yaw;
    this.decorGroup.add(g);
    const mats = getMaterialLibrary();
    const canopy = style === 'canopy', gate = style === 'gate';
    const h = style === 'hall' ? 4.15 : gate ? 3.45 : canopy ? 2.85 : 2.8;
    const walls = mats.sliceable[style === 'stone' || gate ? MaterialId.COBBLESTONE : MaterialId.PLASTER];
    const wood = mats.timberDark;
    const roof = mats.sliceable[style === 'stone' || id === 'market' ? MaterialId.ROOF_SLATE :
      id === 'forester' || id === 'barn' ? MaterialId.ROOF_MOSS : MaterialId.ROOF_TILE];
    const wallNode = `windmere-${id}-walls`;
    const roofNode = `windmere-${id}-roof`;
    this.physics.registerSupportNode(wallNode, true);
    this.physics.registerSupportNode(roofNode, false, [[wallNode]]);
    let signHost: SliceableEntity | null = null;
    if (!gate) this.fixedPart(g, 0, .09, 0, w, .22, d, mats.cobblePaving, true);
    if (canopy || gate) {
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        const thick = gate ? (w - 3.8) / 2 : .3;
        const post = this.fixedPart(g, sx * (w - thick) / 2, h / 2, sz * (d / 2 - .41), thick, h,
          gate ? .82 : .3, gate ? walls : wood, false, 0, 0, wallNode, b.name + ' pillar');
        if (sz > 0 && !signHost) signHost = post;
      }
      if (id === 'market') {
        for (const sx of [-1,1]) {
          const table = this.fixedPart(g, sx * 3.2, .57, -.7, 2.85, .87, .96, wood);
          this.bindDecor(table, this.addDecorBox(g, sx * 3.2, 1.06, -.7, 3.1, .12, 1.1, mats.sliceable[MaterialId.WOOD]));
          this.addDecorBox(g, sx * 3.2, 2.61, d / 2 + .25, 3.25, .055, 1.3, this.fabric, -.13);
        }
      }
    } else {
      this.fixedPart(g, 0, h / 2, -d / 2 + .18, w, h, .36, walls, false, 0, 0, wallNode, b.name + ' rear wall');
      for (const side of [-1,1]) {
        this.fixedPart(g, side * (w / 2 - .17), h / 2, 0, .34, h, d, walls, false, 0, 0, wallNode, b.name + ' side wall');
        const front = this.fixedPart(g, side * (w + 1.85) / 4, h / 2, d / 2 - .18, (w - 1.85) / 2, h, .36,
          walls, false, 0, 0, wallNode, b.name + ' facade');
        this.bindDecor(front, this.addDecorBox(g, side * (w / 2 - .24), h / 2, d / 2 + .026, .21, h, .18, wood));
        if (this.assets.village.window) {
          const window = this.assets.village.window.clone();
          window.position.set(side * w * .30, 1.65, d / 2 + .015);
          window.scale.setScalar(.82);
          g.add(window);
          this.bindDecor(front, window);
        }
      }
      signHost = this.fixedPart(g, 0, h - .21, d / 2 - .18, 1.89, .42, .36, wood, false, 0, 0, roofNode);
      this.fixedPart(g, 0, .06, d / 2 + .33, 2.25, .19, .86, mats.trim, true);
      this.spawnLocalFurniture(x, y + .21, z, yaw, -w * .26, -d * .20, style === 'hall' ? 'table' : 'cabinet', 0, .79);
      if (id === 'hall' || id === 'mill' || id === 'store') {
        this.spawnLocalFurniture(x, y + .21, z, yaw, w * .26, -d * .18, 'table', Math.PI / 2, .82);
      }
    }
    const pitch = style === 'hall' ? .63 : gate ? .38 : .46;
    const span = (w / 2 + .39) / Math.cos(pitch);
    for (const side of [-1,1]) {
      const panel = this.fixedPart(g, side * (w / 4 + .19), h + Math.sin(pitch) * span / 2 + .04, 0,
        span, .23, d + 1.05, roof, true, -side * pitch, 0, roofNode, b.name + ' roof');
      this.bindDecor(panel, this.addDecorBox(g, side * (w / 4 + .19), h + Math.sin(pitch) * span / 2 + .035,
        d / 2 + .55, span, .19, .17, wood, 0, 0, -side * pitch));
    }
    if (!canopy && !gate) {
      const gable = new THREE.Shape();
      gable.moveTo(-w / 2,0); gable.lineTo(w / 2,0); gable.lineTo(0,(w / 2) * Math.tan(pitch)); gable.closePath();
      for (const side of [-1,1]) {
        const mesh = new THREE.Mesh(new THREE.ExtrudeGeometry(gable, { depth: .10, bevelEnabled: false }), walls);
        mesh.rotation.y = side < 0 ? Math.PI : 0;
        mesh.position.set(0, h, side * (d / 2 - .12));
        mesh.castShadow = true;
        this.generatedDecor.add(mesh.geometry);
        g.add(mesh);
        const { assembly, localCenterOffset } = prepareVisualAssemblyFromObject(mesh, 'concrete');
        const q = mesh.getWorldQuaternion(new THREE.Quaternion());
        const pos = mesh.getWorldPosition(new THREE.Vector3()).add(localCenterOffset.applyQuaternion(q));
        const colliders = createColliderDescsForAssembly(assembly, 'concrete', false);
        const entity = this.physics.spawnVisualSliceable(assembly, 'concrete', pos, q, undefined, undefined,
          false, true, roofNode, colliders, b.name + ' gable');
        if (entity) {
          mesh.removeFromParent();
          this.physics.markAuthored(entity, 'valley', MaterialId.COBBLESTONE);
        }
      }
    }
    if (id === 'market' || id === 'store' || id === 'hall' || id === 'mill' || id === 'carpenter' || gate) {
      const sign = new THREE.Mesh(new THREE.PlaneGeometry(2.3, .7), this.signMaterial(b.name));
      sign.position.set(0, h - .11, d / 2 + .08);
      this.generatedDecor.add(sign.geometry);
      if (canopy || gate) this.bindDecor(signHost, this.addDecorBox(g, 0, h - .09, d / 2 + .009, 2.46, .75, .12, wood));
      g.add(sign);
      this.bindDecor(signHost, sign);
    }
  }

  /**
   * Secondary cottages & Blacksmith Workshop — fully sliceable modular walls & roofs + support graphs!
   */
  private buildSecondaryBuilding(
    cx: number,
    cz: number,
    yaw: number,
    style: 'timber' | 'stone' | 'workshop',
    tag: string
  ): void {
    const groundY = getTerrainHeight(cx, cz);
    const mats = getMaterialLibrary();

    this.physics.registerSupportNode(`${tag}_walls`, true);
    this.physics.registerSupportNode(`${tag}_roof`, false, [[`${tag}_walls`]]);

    const w = style === 'workshop' ? 6.8 : 5.8;
    const d = style === 'workshop' ? 6.4 : 6.8;
    const h = 2.95;

    const g = new THREE.Group();
    g.position.set(cx, groundY, cz);
    g.rotation.y = yaw;
    this.addDecorBox(g, 0, 0.15, 0, w + 0.5, 0.3, d + 0.5, mats.trim);
    this.addDecorBox(g, 0, 0.31, 0, w - 0.3, 0.04, d - 0.3, mats.timberDark);
    this.decorGroup.add(g);

    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, 0));
    const floorOff = new THREE.Vector3(0, 0.15, 0).applyQuaternion(q);
    this.physics.tagPhaseSurface(this.addStaticBox(
      cx + floorOff.x,
      groundY + floorOff.y,
      cz + floorOff.z,
      (w + 0.5) * 0.5,
      0.16,
      (d + 0.5) * 0.5,
      0.85,
      0.02,
      yaw
    ), true, g);

    const floorTop = groundY + 0.32;
    this.addThreshold(cx, cz, yaw, d * 0.54 + 0.18, w * 0.32);
    const wallMat = style === 'stone' ? MaterialId.COBBLESTONE : MaterialId.PLASTER;
    this.spawnLocalBox(cx, floorTop, cz, yaw, -w * 0.47, h * 0.5, 0, 0.34, h, d - 0.4, 'concrete', wallMat, true, `${tag}_walls`);
    this.spawnLocalBox(cx, floorTop, cz, yaw, w * 0.47, h * 0.5, 0, 0.34, h, d - 0.4, 'concrete', wallMat, true, `${tag}_walls`);
    this.spawnLocalBox(cx, floorTop, cz, yaw, 0, h * 0.5, -d * 0.47, w - 0.5, h, 0.34, 'concrete', wallMat, true, `${tag}_walls`);
    // Front wall with open doorway
    this.spawnLocalBox(cx, floorTop, cz, yaw, -w * 0.32, h * 0.5, d * 0.47, w * 0.34, h, 0.34, 'concrete', wallMat, true, `${tag}_walls`);
    this.spawnLocalBox(cx, floorTop, cz, yaw, w * 0.32, h * 0.5, d * 0.47, w * 0.34, h, 0.34, 'concrete', wallMat, true, `${tag}_walls`);
    this.spawnLocalBox(cx, floorTop, cz, yaw, 0, h - 0.32, d * 0.47, w * 0.36, 0.64, 0.36, 'wood', MaterialId.WOOD, true, `${tag}_walls`);

    // Roof slabs (sliceable & dependent on walls!)
    const roofY = floorTop + h + 0.92;
    const roofMat = style === 'workshop' ? MaterialId.ROOF_MOSS : style === 'stone' ? MaterialId.ROOF_SLATE : MaterialId.ROOF_TILE;
    this.spawnLocalBox(cx, roofY, cz, yaw, -w * 0.27, 0, 0, w * 0.65, 0.26, d + 0.8, 'wood', roofMat, true, `${tag}_roof`, 0, 0.54);
    this.spawnLocalBox(cx, roofY, cz, yaw, w * 0.27, 0, 0, w * 0.65, 0.26, d + 0.8, 'wood', roofMat, true, `${tag}_roof`, 0, -0.54);

    if (style === 'workshop') {
      // Forge chimney + KayKit/Quaternius Anvil, Iron Bars & Wooden Planks!
      this.spawnLocalBox(cx, floorTop, cz, yaw, w * 0.5 + 0.35, 2.4, -1.2, 1.1, 4.8, 1.1, 'concrete', MaterialId.COBBLESTONE, true);
      const pFront = (lx: number, lz: number) =>
        new THREE.Vector3(lx, 0, lz).applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
      const pAnvil = pFront(1.4, d * 0.5 + 1.5);
      this.spawnGltfSliceable(this.assets.props.anvil, 'metal', MaterialId.METAL, cx + pAnvil.x, groundY, cz + pAnvil.z, yaw, 1.25, false, undefined, 'box', 'Iron anvil');
      const pIron = pFront(-1.6, d * 0.5 + 1.4);
      this.spawnGltfSliceable(this.assets.props.iron_bars, 'metal', MaterialId.METAL, cx + pIron.x, groundY, cz + pIron.z, yaw + 0.2, 0.9, false, undefined, 'box', 'Iron bars');
    } else {
      const pCrate = new THREE.Vector3(2.1, 0, d * 0.5 + 1.1).applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
      this.spawnGltfSliceable(this.assets.props.crate, 'wood', MaterialId.WOOD, cx + pCrate.x, groundY, cz + pCrate.z, yaw, 1.0, false, undefined, 'box', 'Wooden crate');
    }
  }

  /**
   * Central Village Square: stone plaza, sliceable Well, Lanterns, Market Stalls, Cart & Crates.
   */
  private buildVillageSquare(): void {
    const sqY = getTerrainHeight(0, 0);
    const mats = getMaterialLibrary();
    const edges = [[-10.8,-7.8],[-7.8,-9.8],[8.35,-9.3],[11.35,-5.4],[10.3,7.6],
      [6.5,9.55],[-8.85,9.1],[-11.4,5.8]];
    const paving = new THREE.Shape(edges.map(([x,z]) => new THREE.Vector2(x,-z)));
    const slab = new THREE.ShapeGeometry(paving);
    slab.rotateX(-Math.PI/2);
    const uvs = slab.getAttribute('uv'), pos = slab.getAttribute('position');
    for (let i = 0; i < pos.count; i++) {
      uvs.setXY(i, (pos.getX(i) + 12) / 24, (pos.getZ(i) + 10) / 20);
      pos.setY(i,sqY + .035);
    }
    const stone = new THREE.Mesh(slab,mats.cobblePaving);
    stone.receiveShadow = true;
    this.ownDecoration(stone);

    this.physics.registerSupportNode('well_postL', true);
    this.physics.registerSupportNode('well_postR', true);
    this.physics.registerSupportNode('well_roof', false, [['well_postL', 'well_postR']]);

    this.spawnPart(1.8, 0.85, 0.4, 'concrete', MaterialId.COBBLESTONE, 0, sqY + 0.45, -0.75, 0, 0, 0, true);
    this.spawnPart(1.8, 0.85, 0.4, 'concrete', MaterialId.COBBLESTONE, 0, sqY + 0.45, 0.75, 0, 0, 0, true);
    this.spawnPart(0.4, 0.85, 1.1, 'concrete', MaterialId.COBBLESTONE, -0.7, sqY + 0.45, 0, 0, 0, 0, true);
    this.spawnPart(0.4, 0.85, 1.1, 'concrete', MaterialId.COBBLESTONE, 0.7, sqY + 0.45, 0, 0, 0, 0, true);

    this.spawnPart(0.22, 2.2, 0.22, 'wood', MaterialId.WOOD, -0.82, sqY + 1.5, 0, 0, 0, 0, true, 'well_postL');
    this.spawnPart(0.22, 2.2, 0.22, 'wood', MaterialId.WOOD, 0.82, sqY + 1.5, 0, 0, 0, 0, true, 'well_postR');
    this.spawnPart(1.38, .16, 1.72, 'wood', MaterialId.ROOF_TILE, -.58, sqY + 2.82, 0, 0, 0, .46, true, 'well_roof');
    this.spawnPart(1.38, .16, 1.72, 'wood', MaterialId.ROOF_TILE, .58, sqY + 2.82, 0, 0, 0, -.46, true, 'well_roof');

    // Market stalls with support-linked canopies
    const stallSpots: [number, number, number][] = [
      [-9.1, -7.5, 0.25],
      [9.3, 7.1, -0.4],
    ];
    for (let i = 0; i < stallSpots.length; i++) {
      const [sx, sz, syaw] = stallSpots[i];
      const y = getTerrainHeight(sx, sz);
      this.physics.registerSupportNode(`st${i}_p1`, true);
      this.physics.registerSupportNode(`st${i}_p2`, true);
      this.physics.registerSupportNode(`st${i}_top`, false, [[`st${i}_p1`, `st${i}_p2`]]);

      this.spawnLocalBox(sx, y, sz, syaw, -1.3, 1.1, 0, 0.18, 2.2, 0.18, 'wood', MaterialId.WOOD, true, `st${i}_p1`);
      this.spawnLocalBox(sx, y, sz, syaw, 1.3, 1.1, 0, 0.18, 2.2, 0.18, 'wood', MaterialId.WOOD, true, `st${i}_p2`);
      this.spawnLocalBox(sx, y, sz, syaw, 0, 2.25, 0, 3.2, 0.16, 1.8, 'wood', MaterialId.ROOF_TILE, true, `st${i}_top`, 0.18);
      this.spawnGltfSliceable(this.assets.props.barrel, 'wood', MaterialId.WOOD, sx, y, sz, syaw, 1.0, false, undefined, 'box', 'Wooden barrel');
    }

    // Lantern posts (with solid colliders!)
    const lanternCoords: [number, number][] = [
      [-8, 8],
      [8, 8],
      [-8, -8],
      [8, -8],
      [-16, 28],
      [34, 8],
    ];
    for (const [lx, lz] of lanternCoords) {
      const ly = getTerrainHeight(lx, lz);
      const post = new THREE.Group();
      post.position.set(lx, ly, lz);
      this.addDecorBox(post, 0, 1.4, 0, 0.16, 2.8, 0.16, mats.timberDark);
      this.addDecorBox(post, 0.35, 2.7, 0, 0.7, 0.12, 0.12, mats.timberDark);
      this.addDecorBox(post, 0.62, 2.42, 0, 0.28, 0.38, 0.28, mats.lanternGlow);
      this.decorGroup.add(post);
      this.lightAt(post, .62, 2.31, 0, 24, 11);
      this.addStaticBox(lx, ly + 1.4, lz, 0.12, 1.4, 0.12);
    }

    // Real KayKit / Quaternius props in the square
    this.spawnGltfSliceable(this.assets.ruins.crates_stacked, 'wood', MaterialId.WOOD, -4.0, sqY, 5.2, 0.25, 0.85, false, undefined, 'box', 'Stacked crates');
    this.spawnGltfSliceable(this.assets.ruins.barrel_large, 'wood', MaterialId.WOOD, 4.6, sqY, 4.8, -0.2, 0.9, false, undefined, 'box', 'Heavy barrel');
    this.spawnGltfSliceable(this.assets.props.crate_metal, 'metal', MaterialId.METAL, -6.2, sqY, -4.2, 0.6, 1.0, false, undefined, 'box', 'Metal crate');
    this.spawnGltfSliceable(this.assets.props.bench, 'wood', MaterialId.WOOD, 5.4, sqY, -4.0, -0.7, 1.0, false, undefined, 'box', 'Wooden bench');
  }

  /** River bridge with fixed, destructible approaches and a supported deck and railing assembly. */
  private buildRiverBridge(bridge: typeof BRIDGES[number]): void {
    const [bx, bz] = bridge.center;
    const deckY = 2.15;
    const mats = getMaterialLibrary();

    const g = new THREE.Group();
    g.position.set(bx, deckY, bz);
    const tag = `windmere-bridge-${bx}-${bz}`;
    const piers = [-1, 1].map((side) => {
      const id = tag + '-pier-' + side;
      this.physics.registerSupportNode(id, true);
      this.fixedPart(g, side * 4.5, -1.6, 0, 1.2, 3.0, 4.4, mats.sliceable[MaterialId.CONCRETE], false, 0, 0, id, 'River bridge pier');
      this.fixedPart(g, side * 9.2, -.35, 0, 5, .31, 4.2, mats.sliceable[MaterialId.WOOD], true,
        -side * .15, 0, undefined, 'River bridge approach');
      return id;
    });
    this.physics.registerSupportNode(tag + '-deck', false, [piers]);
    this.physics.registerSupportNode(tag + '-rails', false, [[tag + '-deck']]);
    this.fixedPart(g, 0, 0, 0, 14.6, .32, 4.2, mats.sliceable[MaterialId.WOOD],
      true, 0, 0, tag + '-deck', 'River bridge deck');

    for (const sz of [-1.9, 1.9]) {
      for (const px of [-5.5, 0, 5.5]) {
        this.spawnPart(0.24, 1.05, 0.24, 'wood', MaterialId.WOOD, bx + px, deckY + 0.68, bz + sz, 0, 0, 0, true, tag + '-rails');
      }
      this.spawnPart(13.5, 0.16, 0.18, 'wood', MaterialId.WOOD, bx, deckY + 1.15, bz + sz, 0, 0, 0, true, tag + '-rails');
    }

    // Bridge deck barrel & shore stones for river crossing exchanges
    this.spawnGltfSliceable(this.assets.props.barrel, 'wood', MaterialId.WOOD, bx - 1.2, deckY + 0.16, bz + 0.85, 0.3, 0.9, false, undefined, 'box', 'Wooden barrel');
    const westStone = createBoulderPoly(0.32, MaterialId.CONCRETE, 31);
    this.physics.spawnSliceable(westStone, 'concrete', new THREE.Vector3(bx - 12.5, getTerrainHeight(bx - 12.5, bz + 1.8) + .30, bz + 1.8), new THREE.Quaternion(), undefined, undefined, false, false, undefined, 'Loose stone');
    const eastStone = createBoulderPoly(0.36, MaterialId.CONCRETE, 47);
    this.physics.spawnSliceable(eastStone, 'concrete', new THREE.Vector3(bx + 12.2, getTerrainHeight(bx + 12.2, bz - 1.4) + .34, bz - 1.4), new THREE.Quaternion(), undefined, undefined, false, false, undefined, 'Loose stone');
  }

  /**
   * Ancient Ruins at (-115, -60): Real KayKit Dungeon pillars, arches, broken walls & crates (all sliceable!).
   */
  private buildAncientRuins(): void {
    const [rx, rz] = REGIONS.ruins.center;
    const baseY = getTerrainHeight(rx, rz);

    const daisPoly = createBoxPoly(16, 0.6, 14, MaterialId.CONCRETE);
    this.physics.tagPhaseDeck(this.physics.spawnSliceable(
      daisPoly, 'concrete', new THREE.Vector3(rx, baseY + 0.25, rz), new THREE.Quaternion(),
      undefined, undefined, false, true
    ));
    const daisTop = baseY + 0.55;
    this.spawnPart(6.2, 0.24, 1.05, 'concrete', MaterialId.COBBLESTONE, rx, baseY + 0.09, rz + 8.12, 0, 0, 0, true);
    this.spawnPart(5.6, 0.40, 0.85, 'concrete', MaterialId.COBBLESTONE, rx, baseY + 0.18, rz + 7.52, 0, 0, 0, true);

    const colPositions: [number, number, string][] = [
      [-5.5, -4.5, 'pillar_decorated'],
      [0, -4.5, 'pillar'],
      [5.5, -4.5, 'pillar_decorated'],
      [-5.5, 4.5, 'pillar'],
      [5.5, 4.5, 'pillar'],
    ];
    for (const [ox, oz, key] of colPositions) {
      this.spawnGltfSliceable(this.assets.ruins[key], 'concrete', MaterialId.CONCRETE, rx + ox, daisTop, rz + oz, 0, 1.0, true, undefined, 'prism');
    }

    // Broken & arched KayKit ruin walls + support-linked arch lintel
    this.spawnGltfSliceable(this.assets.ruins.wall_broken, 'concrete', MaterialId.CONCRETE, rx - 6.8, daisTop, rz, Math.PI * 0.5, 1.0, true);
    this.spawnGltfSliceable(this.assets.ruins.wall_cracked, 'concrete', MaterialId.CONCRETE, rx + 6.8, daisTop, rz, -Math.PI * 0.5, 1.0, true);
    this.spawnGltfSliceable(this.assets.ruins.wall_arched, 'concrete', MaterialId.CONCRETE, rx - 11, baseY, rz - 3, Math.PI * 0.44, 1.12, true);

    this.physics.registerSupportNode('ruin_col_L', true);
    this.physics.registerSupportNode('ruin_col_R', true);
    this.physics.registerSupportNode('ruin_arch', false, [['ruin_col_L', 'ruin_col_R']]);

    this.spawnGltfSliceable(this.assets.ruins.pillar, 'concrete', MaterialId.CONCRETE, rx - 2.6, daisTop, rz - 8.5, 0, 1.1, true, 'ruin_col_L', 'prism');
    this.spawnGltfSliceable(this.assets.ruins.pillar, 'concrete', MaterialId.CONCRETE, rx + 2.6, daisTop, rz - 8.5, 0, 1.1, true, 'ruin_col_R', 'prism');
    this.spawnPart(6.8, 0.85, 1.3, 'concrete', MaterialId.CONCRETE, rx, daisTop + 4.8, rz - 8.5, 0, 0, 0, true, 'ruin_arch');

    const wedgePoly = createWedgePoly(2.4, 1.2, 2.6, MaterialId.CONCRETE);
    this.physics.spawnSliceable(wedgePoly, 'concrete', new THREE.Vector3(rx, daisTop + 0.6, rz), new THREE.Quaternion(), undefined, undefined, false, false, undefined, 'Stone wedge');
    const boulder = createBoulderPoly(0.95, MaterialId.CONCRETE, 19);
    this.physics.spawnSliceable(boulder, 'concrete', new THREE.Vector3(rx + 8.5, baseY + 0.8, rz + 2.5), new THREE.Quaternion(), undefined, undefined, false, false, undefined, 'Loose boulder');
    const rubbleA = createBoulderPoly(0.34, MaterialId.CONCRETE, 53);
    this.physics.spawnSliceable(rubbleA, 'concrete', new THREE.Vector3(rx - 3.6, daisTop + 0.32, rz + 2.2), new THREE.Quaternion(), undefined, undefined, true, false, undefined, 'Stone fragment');
    const rubbleB = createBoulderPoly(0.4, MaterialId.CONCRETE, 67);
    this.physics.spawnSliceable(rubbleB, 'concrete', new THREE.Vector3(rx + 3.2, daisTop + 0.38, rz - 2.1), new THREE.Quaternion(), undefined, undefined, true, false, undefined, 'Stone fragment');
  }

  /**
   * Open Spell Field at (92, -72): KayKit pillars, ResourceBits stacks & boulders.
   */
  private buildOpenSpellField(): void {
    const [fx, fz] = REGIONS.field.center;
    const baseY = getTerrainHeight(fx, fz);

    this.spawnGltfSliceable(this.assets.ruins.pillar_decorated, 'concrete', MaterialId.CONCRETE, fx - 5.5, baseY, fz - 12, 0, 1.05, true, undefined, 'prism');
    this.spawnGltfSliceable(this.assets.ruins.pillar, 'concrete', MaterialId.CONCRETE, fx, baseY, fz - 13.5, 0, 1.1, true, undefined, 'prism');
    this.spawnGltfSliceable(this.assets.ruins.pillar_decorated, 'concrete', MaterialId.CONCRETE, fx + 5.5, baseY, fz - 12, 0, 1.05, true, undefined, 'prism');

    this.spawnGltfSliceable(this.assets.props.stone_bricks, 'concrete', MaterialId.CONCRETE, fx - 13.5, baseY, fz + 2.5, 0.2, 1.15, false, undefined, 'box', 'Stone bricks');
    this.spawnGltfSliceable(this.assets.props.wood_planks, 'wood', MaterialId.WOOD, fx + 13.5, baseY, fz + 2.5, -0.2, 1.15, false, undefined, 'box', 'Timber planks');
    this.spawnGltfSliceable(this.assets.props.iron_bars, 'metal', MaterialId.METAL, fx - 11.8, baseY, fz + 8.6, 0, 1.15, false, undefined, 'box', 'Iron bars');
    this.spawnGltfSliceable(this.assets.ruins.crates_stacked, 'wood', MaterialId.WOOD, fx + 12.2, baseY, fz + 8.5, 0.2, 1.0, false, undefined, 'box', 'Stacked crates');
    this.spawnGltfSliceable(this.assets.props.wood_logs, 'wood', MaterialId.WOOD, fx + 14.4, baseY, fz - 4.5, -0.25, 1.1, false, undefined, 'box', 'Timber logs');

    // Modest raised stone practice elevations + carryable crates for traversal & carry trials
    this.spawnPart(3.8, 2.2, 3.8, 'concrete', MaterialId.COBBLESTONE, fx - 17.5, baseY + 1.1, fz + 11.5, 0, 0, 0, true);
    this.spawnPart(3.6, 4.4, 3.6, 'concrete', MaterialId.COBBLESTONE, fx + 17.5, baseY + 2.2, fz + 11.5, 0, 0, 0, true);
    this.spawnGltfSliceable(this.assets.props.crate, 'wood', MaterialId.WOOD, fx - 13.5, baseY, fz + 12.2, 0.35, 0.9, false, undefined, 'box', 'Wooden crate');
    this.spawnGltfSliceable(this.assets.props.barrel, 'wood', MaterialId.WOOD, fx + 14.4, baseY, fz + 13.6, -0.15, 0.92, false, undefined, 'box', 'Wooden barrel');
    this.spawnGltfSliceable(this.assets.props.crate_metal, 'metal', MaterialId.METAL, fx + 17.5, baseY + 4.4, fz + 11.5, 0.15, 0.9, false, undefined, 'box', 'Metal crate');
  }

  private buildSpawnMeadowProps(): void {
    const sx = -72;
    const sz = 92;
    const yL = getTerrainHeight(sx - 3.8, sz - 1.5);
    const yR = getTerrainHeight(sx + 4.2, sz + 1.2);
    this.spawnGltfSliceable(this.assets.ruins.pillar, 'concrete', MaterialId.CONCRETE, sx - 3.8, yL, sz - 1.5, 0.2, 0.75, true, undefined, 'prism');
    this.spawnGltfSliceable(this.assets.ruins.crates_stacked, 'wood', MaterialId.WOOD, sx + 4.2, yR, sz + 1.2, -0.2, 0.85, false, undefined, 'box', 'Stacked crates');

    // Individual carryable props near spawn (kept beside the spawn sightline) and cottage entrances
    const c1x = -82.8;
    const c1z = 102.6;
    this.spawnGltfSliceable(this.assets.props.crate, 'wood', MaterialId.WOOD, c1x, getTerrainHeight(c1x, c1z), c1z, 0.35, 0.9, false, undefined, 'box', 'Wooden crate');
    const b1x = -81.0;
    const b1z = 101.6;
    this.spawnGltfSliceable(this.assets.props.barrel, 'wood', MaterialId.WOOD, b1x, getTerrainHeight(b1x, b1z), b1z, -0.2, 0.95, false, undefined, 'box', 'Wooden barrel');
    const c2x = -12.0;
    const c2z = 14.5;
    this.spawnGltfSliceable(this.assets.props.crate, 'wood', MaterialId.WOOD, c2x, getTerrainHeight(c2x, c2z), c2z, 0.55, 0.88, false, undefined, 'box', 'Wooden crate');

    // Loose meadow stones at varied sizes/distances for grounded & thrown self/remote swaps
    const s1 = createBoulderPoly(0.28, MaterialId.CONCRETE, 11);
    this.physics.spawnSliceable(s1, 'concrete', new THREE.Vector3(-79.6, getTerrainHeight(-79.6, 104.2) + 0.26, 104.2), new THREE.Quaternion(), undefined, undefined, false, false, undefined, 'Loose stone');
    const s2 = createBoulderPoly(0.42, MaterialId.CONCRETE, 23);
    this.physics.spawnSliceable(s2, 'concrete', new THREE.Vector3(-75.4, getTerrainHeight(-75.4, 98.6) + 0.39, 98.6), new THREE.Quaternion(), undefined, undefined, false, false, undefined, 'Loose stone');
  }

  private dressValleyStops(): void {
    const props = this.assets.props;
    const items: [THREE.Group | undefined, PropMaterialKind, number, number, number, number, string][] = [
      [props.cart, 'wood', -29.5, 18.4, 0.34, 1.2, 'Wooden cart'],
      [props.barrel, 'wood', -26.8, 19.2, 0.58, 0.91, 'Wooden barrel'],
      [props.bench, 'wood', 81, 72, -2.1, 1.2, 'Wooden bench'],
      [props.wood_logs, 'wood', -36.7, 22.6, 1.5, 1.13, 'Timber logs'],
      [props.crate, 'wood', -39.6, 12.4, .3, .98, 'Wooden crate'],
      [props.cart, 'wood', 38, -9.5, 1.5, .95, 'Handcart'],
      [props.crate_metal, 'metal', 42.5, -7.2, .2, .8, 'Metal crate'],
      [props.barrel, 'wood', 129.5, 61.2, .2, 1, 'Mill barrel'],
      [props.crate, 'wood', 141, 53, .26, 1, 'Wooden crate'],
      [props.wood_planks, 'wood', 148, 54, .7, .85, 'Timber planks'],
      [props.barrel, 'wood', 5.3, 116.5, .2, .92, 'Farm barrel'],
      [props.crate, 'wood', -2.5, 113.9, .2, .97, 'Harvest crate'],
      [props.cart, 'wood', 9.3, 119, .9, .92, 'Farm cart'],
      [props.iron_bars, 'metal', 149, -105.8, .3, 1.12, 'Iron bars'],
      [props.stone_bricks, 'concrete', 143.9, -101.4, .1, 1.05, 'Cut stone'],
      [props.stone_bricks, 'concrete', 142, -105.4, .91, .94, 'Cut stone'],
      [props.crate_metal, 'metal', 153, -103, .3, .98, 'Metal crate'],
      [props.wood_planks, 'wood', 136, -119, .33, 1, 'Quarry timber'],
      [props.wood_logs, 'wood', -117, -117, .44, 1.1, 'Timber logs'],
      [props.crate, 'wood', -56.4, -127.3, .4, .7, 'Wooden crate'],
      [props.barrel, 'wood', -56.0, -143, .4, .78, 'Wooden barrel'],
      [props.bench, 'wood', -28, -147, 0.04, 1.4, 'Wooden bench'],
      [props.wood_logs, 'wood', -111.7, -134.2, 1.18, 1.65, 'Timber logs'],
      [props.wood_planks, 'wood', 78.3, 18.2, 0.18, 0.92, 'Timber planks'],
    ];
    for (const [model, kind, x, z, yaw, scale, label] of items) {
      this.spawnGltfSliceable(model, kind, getOuterMaterialId(kind), x, getTerrainHeight(x, z), z, yaw, scale, false, undefined, 'box', label);
    }
    const lookout = [[-35, -148], [-35.2, -145], [-33.6, -142.8], [-30.7, -140.8], [-27.6, -140.4], [-24.6, -140.7]];
    for (let i = 0; i < lookout.length; i++) {
      const [x, z] = lookout[i];
      this.spawnPart(2.66, 0.52, 0.54, 'concrete', MaterialId.COBBLESTONE,
        x, getTerrainHeight(x, z) + 0.19, z, (lookout.length - i - 1) * 0.32, 0, 0, true);
    }
  }

  private buildValleyDetails(): void {
    const mats = getMaterialLibrary();
    const timber = mats.sliceable[MaterialId.WOOD];
    const pier = new THREE.Group();
    pier.position.set(126.95, 1.56, 65.3);
    pier.rotation.y = -.67;
    this.decorGroup.add(pier);
    this.fixedPart(pier, 0, -.25, 4.2, 2.55, .2, 8.5, timber, true);
    this.fixedPart(pier, 0, .32, -.95, 2.62, .21, 2.7, timber, true, 0, .42);
    for (const x of [-1.1,1.1]) for (const z of [2.1,5.3,8.1]) {
      this.fixedPart(pier, x, -.84, z, .21, 2.5, .21, mats.timberDark);
    }
    const wheel = new THREE.Group();
    wheel.position.set(124.6, 2.47, 65.8);
    wheel.rotation.set(Math.PI * .5, 0, -.6);
    this.decorGroup.add(wheel);
    this.wheel = wheel;
    for (const z of [-.34,.34]) {
      const rim = new THREE.Mesh(new THREE.TorusGeometry(1.68,.08,5,18), mats.timberDark);
      rim.position.z = z;
      this.generatedDecor.add(rim.geometry);
      wheel.add(rim);
    }
    for (let i = 0; i < 12; i++) {
      const a = i / 12 * Math.PI * 2;
      this.addDecorBox(wheel, Math.cos(a)*1.56,Math.sin(a)*1.56,0,.26,.15,.83,timber,0,0,a);
      if (i % 2 === 0) this.addDecorBox(wheel, Math.cos(a)*.82,Math.sin(a)*.82,0,1.68,.115,.135,timber,0,0,a);
    }
    const yard = new THREE.Group();
    const [qx, qz] = REGIONS.quarry.center;
    yard.position.set(qx - 5.4, getTerrainHeight(qx - 5.4, qz - 9.6), qz - 9.6);
    this.decorGroup.add(yard);
    this.fixedPart(yard, 0, 3.2, 0, .48, 6.65, .48, mats.timberDark);
    this.fixedPart(yard, 2.45, 6.32, 0, 6.8, .32, .34, timber);
    this.fixedPart(yard, 1.25, 4.88, 0, 4.15, .29, .31, mats.timberDark, false, .82);
    this.addDecorBox(yard, 5.31, 4.75, 0, .075, 3, .075, mats.timberDark);
    for (const [originX, originZ, count, yaw] of [[-28,86,7,0],[26,118,6,.14],[-91,51,8,-.02],[-48,18,4,1.57]]) {
      for (let i = 0; i < count; i++) {
        const x = originX + Math.cos(yaw)*i*2.55, z = originZ - Math.sin(yaw)*i*2.55;
        if (i === Math.floor(count / 2)) continue;
        const y = getTerrainHeight(x,z);
        this.spawnPart(2.45,.17,.16,'wood',MaterialId.WOOD,x,y+.62,z,yaw);
        this.spawnPart(.19,.88,.19,'wood',MaterialId.WOOD,x-1.07*Math.cos(yaw),y+.36,z+1.07*Math.sin(yaw),yaw);
      }
    }
    for (const [sx,sz,count,heading] of [[-22,-9,3,0],[-27,-6.5,3,1.57],[24,-1.4,3,0],[28,-6,2,1.57],[7,12.7,3,1.57]]) {
      for (let i = 0; i < count; i++) {
        const x = sx + Math.cos(heading) * i * 2.2;
        const z = sz - Math.sin(heading) * i * 2.2;
        const y = getTerrainHeight(x,z);
        this.spawnPart(2.24,.64,.52,'concrete',MaterialId.COBBLESTONE,x,y+.27,z,heading);
      }
    }
    for (const [name, x, z, yaw] of [
      ['Windmere Village', -79, 101, -.5],
      ['Ancient Ruins', -49, -11, .65],
      ['North Ridge Cave', -60, -119, .28],
      ['Lake Silverbrook', 119, 58, -.8],
      ['Quarry', 113, -89, .86],
    ] as const) {
      const post = new THREE.Group();
      post.position.set(x, getTerrainHeight(x,z), z);
      post.rotation.y = yaw;
      this.decorGroup.add(post);
      this.fixedPart(post, 0, .86, 0, .14, 1.72, .14, mats.timberDark);
      this.addDecorBox(post, 0, 1.56, 0, 1.8, .5, .13, mats.timberDark);
      const sign = new THREE.Mesh(new THREE.PlaneGeometry(1.75,.47),this.signMaterial(name));
      sign.position.set(0,1.56,.069);
      this.generatedDecor.add(sign.geometry);
      post.add(sign);
    }
  }

  public update(elapsed: number, daylight: number, focus: THREE.Vector3): void {
    if (this.wheel) this.wheel.rotation.y = elapsed * .48;
    const darkness = 1 - daylight;
    getMaterialLibrary().lanternGlow.emissiveIntensity = .075 + darkness * .62;
    for (const { light, strength } of this.lights) {
      const d = Math.hypot(light.parent!.position.x - focus.x, light.parent!.position.z - focus.z);
      light.intensity = strength * darkness * THREE.MathUtils.clamp((30 - d) / 14, 0, 1);
      light.visible = light.intensity > .05;
    }
  }

  public buildAll(): void {
    this.clearDecor();
    for (const b of BUILDINGS) {
      const { x, z, yaw, style } = b;
      switch (style) {
        case 'hero': this.buildHeroCottage1(x, z, yaw); break;
        case 'bakery': this.buildHeroCottage2(x, z, yaw); break;
        case 'inn': this.buildInn(x, z, yaw); break;
        case 'tower': this.buildWatchtower(x, z); break;
        case 'smithy': this.buildSecondaryBuilding(x, z, yaw, 'workshop', b.id); break;
        default: this.buildWayside(b);
      }
    }
    this.buildVillageSquare();
    for (const bridge of BRIDGES) this.buildRiverBridge(bridge);
    this.buildValleyDetails();
    this.buildAncientRuins();
    this.buildOpenSpellField();
    this.buildSpawnMeadowProps();
    this.dressValleyStops();
  }

  public spawnFallingBlockNear(playerPos: THREE.Vector3, forward: THREE.Vector3): boolean {
    if (this.physics.getDynamicBodyCount() >= CONFIG.slicer.maxDynamicBodies) {
      return false;
    }
    const spawnPos = playerPos
      .clone()
      .addScaledVector(forward, 5.5)
      .add(new THREE.Vector3((Math.random() - 0.5) * 1.4, 5.2, (Math.random() - 0.5) * 1.4));
    const groundY = getTerrainHeight(spawnPos.x, spawnPos.z);
    if (spawnPos.y < groundY + 3.5) spawnPos.y = groundY + 5.2;

    const kinds: PropMaterialKind[] = ['concrete', 'wood', 'metal'];
    const kind = kinds[Math.floor(Math.random() * kinds.length)];
    const size = kind === 'metal' ? 0.85 : 1.15;
    const poly = createBoxPoly(size, size, size, getOuterMaterialId(kind));
    const quat = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(Math.random() * 0.5, Math.random() * Math.PI, Math.random() * 0.5)
    );
    const label = kind === 'metal' ? 'Metal block' : kind === 'wood' ? 'Timber block' : 'Stone block';
    const spawned = this.physics.spawnSliceable(
      poly,
      kind,
      spawnPos,
      quat,
      new THREE.Vector3(0, -1.5, 0),
      new THREE.Vector3((Math.random() - 0.5) * 1.2, 0, (Math.random() - 0.5) * 1.2),
      false,
      false,
      undefined,
      label
    );
    return spawned !== null;
  }
}
