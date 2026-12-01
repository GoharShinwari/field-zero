import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { DistrictAsset, DistrictAssets } from './assetLoader';
import { DISTRICT_DOCK, DISTRICT_STREETS } from './districtLayout';
import { PropMaterialKind } from './config';
import { DistrictBlockRendering } from './districtBlockRendering';
import { DistrictExpansion } from './districtExpansion';
import { Dimensions, districtColliders, fitDistrictModel } from './districtProps';
import { getOuterMaterialId } from './materials';
import { prepareVisualAssemblyFromObject } from './meshSlicer';
import { PhysicsRegistry } from './physics';
import { buildPublicSpaces, furnishPublicSpaces } from './publicSpaces';
import { getTerrainHeight } from './terrain';

const GRADE = 2.2;
const CONCRETE = 0x929b9e;
const DECK = 0x667275;
const STEEL = 0x42636f;
const PANEL = 0xa37b5d;
const ACCENT = 0xdcad6a;
const WINDOW = 0x29434d;
const identity = new THREE.Quaternion();
const up = new THREE.Vector3(0, 1, 0);

interface RoadMark {
  x: number;
  z: number;
  w: number;
  d: number;
}

export class BreakwaterDistrict {
  private readonly architecture = new Map<string, THREE.Mesh>();
  private readonly materials = new Map<number, THREE.MeshStandardMaterial>();
  private readonly grounds = new THREE.Group();
  private readonly blockRendering = new DistrictBlockRendering(this.grounds);
  private roadMarkings?: THREE.InstancedMesh;
  private readonly roadLayout: RoadMark[] = [];
  private markedTerrainRevision = -1;
  private hallSign?: THREE.Mesh;
  private readonly gullTransform = new THREE.Object3D();
  private gulls?: THREE.InstancedMesh;
  private readonly vegetation: { pivot: THREE.Group; phase: number }[] = [];
  private readonly authoredStructures: (() => void)[] = [];
  private readonly assetTemplates = new Map<string, THREE.Object3D>();
  private readonly windowTemplates = new Map<string, { frame: THREE.Group; glass: THREE.Group; opening: THREE.Box3 }>();
  private readonly glass = new THREE.MeshStandardMaterial({
    color: 0x64b1c7, transparent: true, opacity: .68, roughness: .21, metalness: .23, depthWrite: false,
  });
  public readonly expansion: DistrictExpansion;

  constructor(private readonly physics: PhysicsRegistry, private readonly assets: DistrictAssets) {
    this.expansion = new DistrictExpansion(this, physics);
  }

  private material(color: number): THREE.MeshStandardMaterial {
    let material = this.materials.get(color);
    if (!material) {
      material = new THREE.MeshStandardMaterial({ color, roughness: 0.91 });
      this.materials.set(color, material);
    }
    return material;
  }

  private shape(size: Dimensions, color: number): THREE.Mesh {
    const key = size.join(',') + '/' + color;
    let mesh = this.architecture.get(key);
    if (!mesh) {
      mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), this.material(color));
      this.architecture.set(key, mesh);
    }
    return mesh;
  }

  private visual(id: DistrictAsset, size: Dimensions): THREE.Object3D {
    const key = id + '/' + size.join(',');
    let template = this.assetTemplates.get(key);
    if (!template) {
      template = fitDistrictModel(this.assets, id, size);
      this.assetTemplates.set(key, template);
    }
    return template;
  }

  public scenic(id: DistrictAsset, size: Dimensions, x: number, z: number, yaw = 0, height?: number): THREE.Group {
    const shape = this.visual(id, size).clone(true);
    const pivot = new THREE.Group();
    shape.position.y = size[1] / 2;
    shape.traverse((node) => {
      if (!(node instanceof THREE.Mesh)) return;
      node.castShadow = id !== 'skyline' && id !== 'shrub';
      node.receiveShadow = true;
    });
    pivot.add(shape);
    pivot.position.set(x, height ?? getTerrainHeight(x, z), z);
    pivot.rotation.y = yaw;
    this.grounds.add(pivot);
    return pivot;
  }

  public part(label: string, size: Dimensions, x: number, y: number, z: number, color: number,
    kind: PropMaterialKind, fixed: boolean, support?: string, model?: DistrictAsset, yaw = 0, glass = false) {
    if (model && !this.assets[model].children.length) model = undefined;
    const modelTemplate = model ? this.visual(model, size) : this.shape(size, color);
    if (glass) modelTemplate.traverse((node) => {
      if (node instanceof THREE.Mesh) node.material = this.glass;
    });
    const { assembly } = prepareVisualAssemblyFromObject(modelTemplate, kind);
    if (glass) assembly.impactMaterial = 'glass';
    if (model === 'tree') assembly.isTreeLike = true;
    const quat = yaw ? new THREE.Quaternion().setFromAxisAngle(up, yaw) : identity;
    const entity = this.physics.spawnVisualSliceable(assembly, kind, new THREE.Vector3(x, y, z), quat,
      undefined, undefined, false, fixed, support, districtColliders(size, kind, model, glass), label);
    if (entity) {
      this.physics.markAuthored(entity, 'breakwater', getOuterMaterialId(kind));
      if (fixed && !model && !glass && !label.endsWith(' door')) this.blockRendering.add(entity, size, color);
      else if (fixed && !glass && model?.startsWith('city') && !label.endsWith(' door')) this.blockRendering.addOpaqueAssembly(entity);
    }
    return entity;
  }

  public windowBay(label: string, model: DistrictAsset, size: Dimensions, center: THREE.Vector3,
    yaw: number, support: string): boolean {
    if (!this.assets[model].children.length) return false;
    const key = model + '/' + size.join(',');
    let template = this.windowTemplates.get(key);
    if (!template) {
      const frame = this.visual(model, size).clone(true) as THREE.Group;
      const glass = frame.clone(true);
      const separate = (group: THREE.Group, keepGlass: boolean): void => {
        const removed: THREE.Mesh[] = [];
        group.traverse((node) => {
          if (!(node instanceof THREE.Mesh) || Array.isArray(node.material)) return;
          const isGlass = node.material.name === 'MI_Glass';
          if (isGlass !== keepGlass) removed.push(node);
          else if (isGlass) node.material = this.glass;
        });
        for (const mesh of removed) mesh.removeFromParent();
      };
      separate(frame, false);
      separate(glass, true);
      const opening = new THREE.Box3().setFromObject(glass);
      if (opening.isEmpty()) return false;
      template = { frame, glass, opening };
      this.windowTemplates.set(key, template);
    }

    const [w, h, depth] = size;
    const { frame, glass, opening } = template;
    const { assembly, localCenterOffset } = prepareVisualAssemblyFromObject(frame, 'concrete');
    const frameParts: RAPIER.ColliderDesc[] = [];
    const add = (left: number, right: number, bottom: number, top: number): void => {
      if (right - left < .015 || top - bottom < .015) return;
      const [collider] = districtColliders([right - left, top - bottom, depth], 'concrete');
      frameParts.push(collider.setTranslation((left + right) / 2 - localCenterOffset.x,
        (bottom + top) / 2 - localCenterOffset.y, -localCenterOffset.z));
    };
    add(-w / 2, opening.min.x, -h / 2, h / 2);
    add(opening.max.x, w / 2, -h / 2, h / 2);
    add(opening.min.x, opening.max.x, -h / 2, opening.min.y);
    add(opening.min.x, opening.max.x, opening.max.y, h / 2);
    const quat = yaw ? new THREE.Quaternion().setFromAxisAngle(up, yaw) : identity;
    const frameEntity = this.physics.spawnVisualSliceable(assembly, 'concrete',
      localCenterOffset.applyQuaternion(quat).add(center), quat,
      undefined, undefined, false, true, support, frameParts, label + ' window frame');
    if (!frameEntity) return false;
    this.physics.markAuthored(frameEntity, 'breakwater', getOuterMaterialId('concrete'));
    this.blockRendering.addOpaqueAssembly(frameEntity);

    const glazing = prepareVisualAssemblyFromObject(glass, 'concrete').assembly;
    glazing.impactMaterial = 'glass';
    const extent = opening.getSize(new THREE.Vector3());
    const pane = opening.getCenter(new THREE.Vector3()).applyQuaternion(quat).add(center);
    const glassEntity = this.physics.spawnVisualSliceable(glazing, 'concrete', pane, quat,
      undefined, undefined, false, true, support,
      districtColliders([extent.x, extent.y, .055], 'concrete', undefined, true), label + ' glass');
    if (glassEntity) this.physics.markAuthored(glassEntity, 'breakwater', getOuterMaterialId('concrete'));
    return true;
  }

  public attachModel(entity: ReturnType<BreakwaterDistrict['part']>, model: DistrictAsset, size: Dimensions,
    x: number, y: number, z: number, yaw = 0): void {
    if (!entity || !this.assets[model].children.length) return;
    const fitted = this.visual(model, size).clone(true);
    fitted.position.set(x, y, z);
    fitted.rotation.y = yaw;
    this.physics.attachDecorToEntity(entity, fitted);
  }

  public sidewalks(model: 'cityWalk' | 'cityWalkCorner', size: Dimensions,
    locations: { x: number; z: number; yaw: number }[]): void {
    const fitted = this.assets[model].children.length ? this.visual(model, size) : this.shape(size, 0xa8a598);
    fitted.updateMatrixWorld(true);
    const transforms = locations.map(({ x, z, yaw }) => {
      const top = getTerrainHeight(x, z) + size[1] * .6;
      const collider = this.physics.addStaticBox(x, top - size[1] / 2, z,
        size[0] / 2, size[1] / 2, size[2] / 2, .85, .04, yaw);
      this.physics.tagPhaseSurface(this.physics.protectCollider(collider, 'Protected sidewalk grade'), true);
      return new THREE.Matrix4().makeRotationY(yaw).setPosition(x, top - size[1] / 2, z);
    });
    const combined = new THREE.Matrix4();
    fitted.traverse((node) => {
      if (!(node instanceof THREE.Mesh)) return;
      const batch = new THREE.InstancedMesh(node.geometry, node.material, transforms.length);
      transforms.forEach((transform, index) => batch.setMatrixAt(index, combined.multiplyMatrices(transform, node.matrixWorld)));
      batch.computeBoundingSphere();
      batch.receiveShadow = true;
      this.grounds.add(batch);
    });
  }

  public addGroundDetail(detail: THREE.Mesh): void {
    detail.receiveShadow = true;
    this.grounds.add(detail);
  }

  public prepareView(): void {
    this.blockRendering.prepareView();
  }

  public compoundPart(label: string, center: THREE.Vector3,
    pieces: readonly { size: Dimensions; offset: THREE.Vector3; rotation?: THREE.Quaternion }[], color: number, kind: PropMaterialKind,
    support: string): void {
    const model = new THREE.Group();
    const colliders: RAPIER.ColliderDesc[] = [];
    for (const { size, offset, rotation } of pieces) {
      const mesh = this.shape(size, color).clone();
      mesh.position.copy(offset);
      if (rotation) mesh.quaternion.copy(rotation);
      model.add(mesh);
      for (const collider of districtColliders(size, kind)) {
        if (rotation) collider.setRotation(rotation);
        colliders.push(collider.setTranslation(offset.x, offset.y, offset.z));
      }
    }
    const { assembly } = prepareVisualAssemblyFromObject(model, kind);
    const entity = this.physics.spawnVisualSliceable(assembly, kind, center, identity, undefined, undefined,
      false, true, support, colliders, label);
    if (entity) this.physics.markAuthored(entity, 'breakwater', getOuterMaterialId(kind));
  }

  public solidBox(size: Dimensions, x: number, y: number, z: number, color: number, yaw = 0,
    protection = 'Protected ground surfacing'): void {
    const mesh = this.shape(size, color).clone();
    mesh.position.set(x, y, z);
    mesh.rotation.y = yaw;
    mesh.receiveShadow = mesh.castShadow = true;
    this.grounds.add(mesh);
    const collider = this.physics.addStaticBox(x, y, z, size[0] / 2, size[1] / 2, size[2] / 2, .85, .04, yaw);
    this.physics.tagPhaseSurface(this.physics.protectCollider(collider, protection), true, mesh);
  }

  public buildingDatum(size: Dimensions, x: number, z: number, yaw = 0, addFooting = true): number {
    let bottom = getTerrainHeight(x, z);
    let top = bottom;
    const cosine = Math.cos(yaw);
    const sine = Math.sin(yaw);
    for (const sx of [-1, 0, 1]) for (const sz of [-1, 0, 1]) {
      const dx = sx * size[0] * .5;
      const dz = sz * size[2] * .5;
      const height = getTerrainHeight(x + dx * cosine + dz * sine, z - dx * sine + dz * cosine);
      bottom = Math.min(bottom, height);
      top = Math.max(top, height);
    }
    if (addFooting && top - bottom > .08) {
      const depth = top - bottom + .18;
      this.solidBox([size[0], depth, size[2]], x, top - depth / 2, z, DECK, yaw, 'Protected terrain foundation');
    }
    return top;
  }

  private streetlight(x: number, z: number, yaw: number, bottom: number): void {
    const size = [.31, 4.9, 1.55] as const;
    const model = this.assets.streetlight.children.length ? this.visual('streetlight', size) : this.shape(size, STEEL);
    this.authorStructure('Streetlight', model, 'metal', x, bottom + size[1] / 2, z, yaw, () => [
      RAPIER.ColliderDesc.cylinder(1.9, .15).setTranslation(0, 1.9 - size[1] / 2, size[2] * .389)
        .setDensity(1.2).setFriction(.8).setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS),
    ], false);
  }

  private authorStructure(label: string, model: THREE.Object3D, kind: PropMaterialKind,
    x: number, y: number, z: number, yaw: number, colliders: () => RAPIER.ColliderDesc[],
    walkable = true, detail?: THREE.Group): void {
    const support = `district-${label}-${x}-${z}`;
    this.authoredStructures.push(() => {
      const { assembly } = prepareVisualAssemblyFromObject(model, kind);
      this.physics.registerSupportNode(support, true);
      const entity = this.physics.spawnVisualSliceable(assembly, kind, new THREE.Vector3(x, y, z),
        new THREE.Quaternion().setFromAxisAngle(up, yaw), undefined, undefined, false, true, support, colliders(), label);
      if (entity) {
        this.physics.markAuthored(entity, 'breakwater', getOuterMaterialId(kind));
        if (walkable) this.physics.tagPhaseDeck(entity);
        if (detail) this.physics.attachDecorToEntity(entity, detail);
      }
    });
  }

  public authorBuilding(model: 'skyline' | 'office' | 'corner' | 'shed' | 'stack' | 'gardenHouse' | 'gableHouse',
    size: Dimensions, x: number, z: number, bottom: number): void {
    const [w, h, d] = size;
    const facade = this.assets[model].children.length ? this.visual(model, size) : this.shape(size, CONCRETE);
    const stack = model === 'stack';
    const label = ({ skyline: 'Skyline block', office: 'Office block', corner: 'Corner building',
      shed: 'Service shed', stack: 'Industrial stack', gardenHouse: 'Garden house', gableHouse: 'Gabled house' })[model];
    const detail = model === 'skyline' ? new THREE.Group() : undefined;
    if (detail) {
      for (let level = 3.4; level < h - 1.1; level += 3.1) for (const side of [-1, 1]) {
        const front = this.shape([w * .78, .35, .11], 0x687b82).clone();
        const flank = this.shape([.11, .35, d * .78], 0x687b82).clone();
        front.position.set(0, level - h / 2, side * (d * .5 + .035));
        flank.position.set(side * (w * .5 + .035), level - h / 2, 0);
        detail.add(front, flank);
      }
    }
    const colliders = () => stack
      ? [RAPIER.ColliderDesc.cylinder(h / 2, w * .45).setFriction(.85)]
      : districtColliders([w * .98, h, d * .98], 'concrete');
    this.authorStructure(label, facade, 'concrete', x, bottom + h / 2, z, 0, colliders, true, detail);
    if (detail) {
      const roof: Dimensions = [w * .78, .5, d * .82];
      const housing: Dimensions = [2.9, 1.06, 2.5];
      const support = `district-${label}-${x}-${z}`;
      this.authoredStructures.push(() => {
        const roofNode = support + '-roof';
        this.physics.registerSupportNode(roofNode, false, [[support]]);
        this.physics.tagPhaseDeck(this.part('Roof cap', roof, x, bottom + h + .25, z, 0xa0a79f, 'concrete', true, roofNode));
        const housingNode = support + '-housing';
        this.physics.registerSupportNode(housingNode, false, [[roofNode]]);
        this.part('Rooftop housing', housing, x - 1.8, bottom + h + 1.03, z - 1, 0xa0a79f, 'metal', true, housingNode);
      });
    }
  }

  public makeSign(text: string, legend: string, width: number): THREE.Mesh {
    const canvas = document.createElement('canvas');
    canvas.width = 768;
    canvas.height = 160;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#182933';
    ctx.fillRect(0, 0, 768, 160);
    ctx.fillStyle = '#e4ad67';
    ctx.fillRect(0, 0, 15, 160);
    ctx.font = '700 60px system-ui';
    ctx.fillStyle = '#f4ede1';
    ctx.fillText(text, 38, 80, 690);
    ctx.font = '600 25px monospace';
    ctx.fillStyle = '#afc0c6';
    ctx.fillText(legend, 42, 123);
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    return new THREE.Mesh(new THREE.PlaneGeometry(width, width * 160 / 768),
      new THREE.MeshBasicMaterial({ map, side: THREE.FrontSide }));
  }

  public roadsideSign(text: string, legend: string, x: number, y: number, z: number, width: number, yaw = 0): void {
    const mesh = this.makeSign(text, legend, width);
    mesh.position.set(x, y, z);
    mesh.rotation.y = yaw;
    this.grounds.add(mesh);
    const height = width * 160 / 768;
    this.solidBox([width, height, .12], x - Math.sin(yaw) * .07, y, z - Math.cos(yaw) * .07, STEEL, yaw, 'Protected travel signage');
    for (const side of [-1, 1]) {
      const span = side * width * .30;
      const px = x + Math.cos(yaw) * span - Math.sin(yaw) * .08;
      const pz = z - Math.sin(yaw) * span - Math.cos(yaw) * .08;
      const base = getTerrainHeight(px, pz);
      const top = y - height * .35;
      this.solidBox([.11, top - base, .11], px, (top + base) / 2, pz, STEEL, yaw, 'Protected travel signage');
    }
  }

  private updateRoadMarkings(revision: number): void {
    if (!this.roadMarkings || revision === this.markedTerrainRevision) return;
    this.markedTerrainRevision = revision;
    const matrix = new THREE.Matrix4();
    const quaternion = new THREE.Quaternion();
    const normal = new THREE.Vector3();
    const position = new THREE.Vector3();
    const size = new THREE.Vector3();
    this.roadLayout.forEach(({ x, z, w, d }, index) => {
      const y = getTerrainHeight(x, z);
      const left = getTerrainHeight(x - w / 2, z);
      const right = getTerrainHeight(x + w / 2, z);
      const north = getTerrainHeight(x, z - d / 2);
      const south = getTerrainHeight(x, z + d / 2);
      normal.set((left - right) / w, 1, (north - south) / d).normalize();
      const followsGrade = normal.y > .8 &&
        Math.abs(y - (left + right) * .5) < .16 && Math.abs(y - (north + south) * .5) < .16;
      size.set(followsGrade ? w : 0, 1, followsGrade ? d : 0);
      matrix.compose(position.set(x, y + .017, z), quaternion.setFromUnitVectors(up, normal), size);
      this.roadMarkings!.setMatrixAt(index, matrix);
    });
    this.roadMarkings.instanceMatrix.needsUpdate = true;
    this.roadMarkings.computeBoundingSphere();
  }

  public buildStatic(parent: THREE.Group): void {
    parent.add(this.grounds);
    const paint = this.material(0xbfc4ba);
    const markSize = new THREE.PlaneGeometry(1, 1);
    markSize.rotateX(-Math.PI / 2);
    const lines = this.roadLayout;
    for (const street of DISTRICT_STREETS) {
      const horizontal = street.w > street.d;
      const length = horizontal ? street.w : street.d;
      for (let offset = -length / 2 + 2; offset < length / 2 - 1; offset += 5) {
        const x = horizontal ? street.x + offset : street.x;
        const z = horizontal ? street.z : street.z + offset;
        if ((x > 36 && x < 60) || DISTRICT_STREETS.some((other) => other !== street &&
          (other.w > other.d) !== horizontal && Math.abs(x - other.x) < other.w / 2 &&
          Math.abs(z - other.z) < other.d / 2)) continue;
        if (Math.abs(x + 122) < 8.8 && Math.abs(z + 68) < 8.8) continue;
        lines.push({ x, z, w: horizontal ? 2.45 : .13, d: horizontal ? .13 : 2.45 });
      }
    }
    for (const z of [11, 39]) {
      for (let x = -11; x <= 0; x += .85) lines.push({ x, z, w: .42, d: 2.2 });
    }
    for (let z = 16; z <= 31; z += 3) lines.push({ x: 19, z, w: 5, d: .12 });
    for (const x of [-114, -108, -102, -96]) lines.push({ x, z: -64.55, w: .095, d: 2.1 });
    const marks = new THREE.InstancedMesh(markSize, paint, lines.length);
    marks.receiveShadow = true;
    marks.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.roadMarkings = marks;
    this.grounds.add(marks);
    this.updateRoadMarkings(0);

    // The low kerb divides the long sprint corridor from the park and service court.
    for (const z of [-51, -22, 1, 22, 48]) {
      const tower = z === -22;
      this.solidBox([2.3, .18, tower ? 6 : 13], -12.9, GRADE + .09, tower ? -25.5 : z, 0xa1a29c);
      this.solidBox([1.55, .15, 13], 1.2, GRADE + .075, z, 0x949d9e);
      this.streetlight(-13.65, tower ? -26.7 : z + 3.2, Math.PI / 2, GRADE + .18);
    }
    this.solidBox([4.3, .24, 66], 34.8, GRADE + .12, -3, 0x848e91);
    for (let i = 0; i < 8; i++) {
      const size = [1.0, 3.65, 8] as const;
      this.authorStructure('Quay retaining wall', this.shape(size, 0x526367), 'concrete',
        DISTRICT_DOCK - 1.8, .46, -31 + i * 8, 0, () => districtColliders(size, 'concrete'));
    }
    for (const z of [-31, -19, -7, 5, 17, 29]) {
      this.streetlight(34.8, z, -Math.PI / 2, GRADE + .24);
    }

    for (const [x, z, height] of [[-31, 0, 6], [-25, -7, 7.4], [-22, 12, 6.5], [-34, 11, 8],
      [-20, 18, 4.9], [-35.6, -4.4, 6.1], [-21, 32, 7.7], [-45, 42, 8], [21, 62, 6.3], [67, 8, 6.4]]) {
      const pivot = this.scenic('tree', [height * .8, height, height * .77], x, z, x * .22);
      this.vegetation.push({ pivot, phase: x + z });
      const y = getTerrainHeight(x, z);
      this.physics.protectCollider(this.physics.addStaticCylinder(x, y + 1.2, z, 1.2, .24), 'Protected scenic tree');
    }
    for (const [x, z] of [[-27, 3], [-32, 4], [-29, 16], [-16, 32], [-34, -8], [26, 57], [70, -7]]) {
      this.scenic('shrub', [2.3, .97, 1.8], x, z, z);
    }
    for (const [x, z, w, h, d] of [[-49, -47, 13, 21, 13], [-62, -41, 11, 26, 13], [-50, 58, 16, 24, 14],
      [-32, -67, 15, 25, 13], [-57, -18, 12, 14, 12], [0, -80, 12, 18, 13], [17, -82, 12, 22, 12],
      [76, -53, 13, 16.8, 16], [76, 21, 12, 16.8, 12], [-38, 63, 13, 21, 12]]) {
      const y = this.buildingDatum([w, h, d], x, z);
      const variant = x < -52 || x === -32 || x === 17 ? 'office' : x > 39 || x === -50 ? 'corner' : 'skyline';
      this.authorBuilding(variant, [w, h, d], x, z, y);
    }
    for (const [x, z, w, h, d] of [[-32, -56, 10, 8, 12], [-21, -54, 8, 10, 9], [7, -53, 9, 8, 9], [72, -39, 10, 8, 9]]) {
      const y = this.buildingDatum([w, h, d], x, z);
      this.authorBuilding('shed', [w, h, d], x, z, y);
    }
    this.authorBuilding('stack', [3.2, 24, 3.2], 25, -58, getTerrainHeight(25, -58));
    this.roadsideSign('TEST YARD', 'STRUCTURES / MATERIALS / FIELD TESTS', 24.8, GRADE + 2.3, 17.5, 5.3, -Math.PI / 2);
    this.roadsideSign('BREAKWATER / 04', 'SERVICE ACCESS', -17.0, GRADE + 2.6, 22.8, 3.65);
    this.roadsideSign('EAST QUAY', 'CHANNEL ACCESS', 34.7, GRADE + 2.8, -5, 3.9, -Math.PI / 2);

    // These five building pads remain as part of the district after the props are destroyed.
    for (const { size, x, z, yaw } of this.fixedBuildings()) this.buildingDatum(size, x, z, yaw);
    this.expansion.buildStatic();
    buildPublicSpaces(this);
    const wing = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, -.17), new THREE.Vector3(.72, .03, -.22), new THREE.Vector3(.38, 0, .14),
      new THREE.Vector3(0, 0, -.17), new THREE.Vector3(.38, 0, .14), new THREE.Vector3(0, 0, .18),
    ]);
    wing.computeVertexNormals();
    this.gulls = new THREE.InstancedMesh(wing, new THREE.MeshStandardMaterial({
      color: 0xd5d9d4, side: THREE.DoubleSide, roughness: 1,
    }), 10);
    this.gulls.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.gulls.boundingSphere = new THREE.Sphere(new THREE.Vector3(49, 11, -21), 28);
    this.grounds.add(this.gulls);
  }

  public update(elapsed: number, breeze: number, player: THREE.Vector3, terrainRevision: number): void {
    this.updateRoadMarkings(terrainRevision);
    for (const { pivot, phase } of this.vegetation) {
      const near = Math.max(0, 1 - player.distanceTo(pivot.position) / 5);
      pivot.rotation.z = Math.sin(elapsed * 1.65 + phase) * (.006 + breeze * .0025 + near * .022);
    }
    if (!this.gulls) return;
    const bird = this.gullTransform;
    for (let i = 0; i < 5; i++) {
      const bearing = elapsed * (0.28 + i * .009) + i * .61;
      const flap = Math.sin(elapsed * 6.3 + i * 1.8) * (.22 + Math.sin(bearing * 2) * .16);
      bird.position.set(49 + 11 * Math.cos(bearing), 10 + i * .47 + Math.sin(bearing * 2) * 1.32,
        -21 + 22 * Math.sin(bearing));
      for (const side of [-1, 1]) {
        bird.rotation.set(0, -bearing + (side < 0 ? Math.PI : 0), flap, 'YXZ');
        bird.scale.setScalar(.83);
        bird.updateMatrix();
        this.gulls.setMatrixAt(i * 2 + Number(side > 0), bird.matrix);
      }
    }
    this.gulls.instanceMatrix.needsUpdate = true;
  }

  private tower(): void {
    const x = -11.5, z = -19;
    const foundation = 'tower-base';
    this.physics.registerSupportNode(foundation, true);
    this.part('Tower foundation', [6.6, .4, 6.4], x, GRADE + .2, z, DECK, 'concrete', true, foundation);
    let deck = foundation;
    for (let floor = 0; floor < 4; floor++) {
      const y = GRADE + .4 + floor * 3.05;
      const posts = [-1, 1].flatMap((sx) => [-1, 1].map((sz) => {
        const id = 'tower-post-' + floor + '-' + sx + '-' + sz;
        this.physics.registerSupportNode(id, false, [[deck]]);
        this.part('Load tower column', [.68, 2.75, .68], x + sx * 2.57, y + 1.375, z + sz * 2.5,
          floor === 0 ? ACCENT : STEEL, 'concrete', true, id);
        return id;
      }));
      deck = 'tower-deck-' + floor;
      this.physics.registerSupportNode(deck, false, [posts]);
      const slab = this.part('Load tower slab', [6.55, .30, 6.35], x, y + 2.9, z, DECK, 'concrete', true, deck);
      this.physics.tagPhaseDeck(slab);
      if (slab) this.physics.attachDecorToEntity(slab, this.shape([6.62, .075, .10], ACCENT).clone().translateZ(3.18));
    }
  }

  private hall(): void {
    const x = 16, z = -18;
    const base = 'hall-foundation';
    this.physics.registerSupportNode(base, true);
    this.part('Transfer Hall foundation', [17.2, .28, 15.8], x, GRADE + .14, z, DECK, 'concrete', true, base);
    const supports = [];
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const id = 'hall-column-' + sx + '-' + sz;
      this.physics.registerSupportNode(id, false, [[base]]);
      this.part('Hall load column', [.68, 6, .68], x + sx * 7.45, GRADE + 3.28, z + sz * 6.8,
        STEEL, 'concrete', true, id);
      supports.push(id);
    }
    const roof = 'hall-roof';
    this.physics.registerSupportNode(roof, false, [supports]);
    this.part('Transfer Hall roof', [17.2, .5, 15.7], x, GRADE + 6.52, z, DECK, 'metal', true, roof);
    for (const side of [-1, 1]) {
      for (let bay = -2; bay <= 2; bay++) {
        const sideX = x + side * 8;
        const bayZ = z + bay * 3.05;
        this.part('Corrugated wall panel', [.22, 6.0, 3.02], sideX, GRADE + 3.28, bayZ, PANEL, 'metal', true);
      }
      const frontX = x + side * 5.55;
      const front = this.part('Hall apron wall', [4.75, 4.66, .36], frontX, GRADE + 2.61, z + 7.7, CONCRETE, 'concrete', true);
      if (front) {
        const sill = this.shape([3.0, .82, .06], WINDOW).clone();
        sill.position.set(0, .85, .205);
        this.physics.attachDecorToEntity(front, sill);
      }
    }
    for (let bay = -2; bay <= 2; bay++) {
      const bayX = x + bay * 3.16;
      this.part('North wall panel', [3.14, 6.0, .25], bayX, GRADE + 3.28, z - 7.7, CONCRETE, 'concrete', true);
    }
    const header = this.part('Loading door header', [15.0, 1.1, .4], x, GRADE + 5.49, z + 7.7, STEEL, 'metal', true, roof);
    this.hallSign ??= this.makeSign('TRANSFER HALL', 'BREAKWATER FREIGHT', 4.7);
    const sign = this.hallSign.clone();
    sign.position.z = .21;
    this.physics.attachDecorToEntity(header, sign);
  }

  private fixedBuildings(): { model: DistrictAsset; label: string; size: Dimensions; x: number; z: number; yaw: number }[] {
    return [
      { model: 'office', label: 'Signal Park offices', size: [11.2, 15.6, 11.4], x: -28, z: -22, yaw: 0 },
      { model: 'corner', label: 'Transit exchange', size: [12.4, 16.8, 9.8], x: -28, z: 29, yaw: 0 },
      { model: 'office', label: 'Harbor control', size: [9.8, 15.6, 10.2], x: 23, z: -48, yaw: Math.PI },
      { model: 'shed', label: 'Pier Annex', size: [15.4, 7.1, 12.2], x: 67, z: -22, yaw: Math.PI / 2 },
      { model: 'shed', label: 'Road maintenance depot', size: [13.4, 6.5, 11.8], x: -32, z: -42, yaw: 0 },
    ];
  }

  private ticketPavilion(): void {
    const x = -21;
    this.physics.registerSupportNode('pavilion-shell', true);
    this.physics.registerSupportNode('pavilion-front', true);
    this.physics.registerSupportNode('pavilion-roof', false, [['pavilion-shell', 'pavilion-front']]);
    this.part('Ticket pavilion shell', [4.65, 3.25, 2.2], x, GRADE + 1.625, 19.55, DECK,
      'concrete', true, 'pavilion-shell');
    this.part('Ticket pavilion frontage', [4.8, 3.25, .7], x, GRADE + 1.625, 21, DECK,
      'concrete', true, 'pavilion-front', 'facade');
    this.physics.tagPhaseDeck(this.part('Ticket pavilion roof', [5, .25, 3.25], x, GRADE + 3.375, 20.0,
      DECK, 'concrete', true, 'pavilion-roof'));

  }

  public spawnProps(): void {
    for (const spawn of this.authoredStructures) spawn();
    this.expansion.spawnProps();
    furnishPublicSpaces(this, this.physics);
    this.hall();
    this.tower();
    const bridgeSupports = [-1, 1].map((side) => {
      const id = 'channel-bridge-pier-' + side;
      this.physics.registerSupportNode(id, true);
      const x = 47.5 + side * 7.2;
      const bottom = getTerrainHeight(x, -35);
      this.part('Channel bridge support', [1.9, 1.82 - bottom, 6.25], x, (1.82 + bottom) / 2, -35,
        CONCRETE, 'concrete', true, id);
      return id;
    });
    this.physics.registerSupportNode('channel-bridge', false, [bridgeSupports]);
    this.physics.tagPhaseDeck(this.part('Channel bridge deck', [24.4, .62, 7.8], 47.5, GRADE - .08, -35, DECK,
      'concrete', true, 'channel-bridge'));
    this.physics.registerSupportNode('channel-bridge-rails', false, [['channel-bridge']]);
    for (const z of [-38.52, -31.48]) for (const x of [38, 44.3, 50.6, 56.9]) {
      this.part('Bridge guard rail', [6.15, .45, .19], x, GRADE + .69, z, STEEL, 'metal', true, 'channel-bridge-rails');
    }

    for (const { model, label, size, x, z, yaw } of this.fixedBuildings()) {
      const ground = this.buildingDatum(size, x, z, yaw, false);
      this.part(label, size, x, ground + size[1] / 2, z, DECK, 'concrete', true, undefined, model, yaw);
    }
    this.ticketPavilion();

    const staging: [string, Dimensions, number, number, number, PropMaterialKind][] = [
      ['Concrete test wall', [4.7, 2.9, .53], -5.0, 14.5, CONCRETE, 'concrete'],
      ['Steel test screen', [3.4, 2.65, .33], 4, 12.0, STEEL, 'metal'],
      ['Timber test panel', [2.25, 2.55, .3], -1.8, 18.2, PANEL, 'wood'],
      ['Concrete test column', [.72, 3.3, .73], -2.0, 8.2, DECK, 'concrete'],
      ['Concrete test column', [.72, 3.3, .73], 3.8, 9.1, DECK, 'concrete'],
    ];
    for (const [label, size, x, z, color, kind] of staging) {
      this.part(label, size, x, GRADE + size[1] / 2, z, color, kind, true);
    }

    const payloads: [DistrictAsset, string, Dimensions, number, number, PropMaterialKind, number][] = [
      ['flatbed', 'Flatbed truck', [2.6, 2.8, 5.5], 16.8, 29, 'metal', Math.PI / 2],
      ['van', 'Service van', [2.2, 2.3, 4.6], 19.8, 22, 'metal', Math.PI / 2],
      ['sedan', 'Parked sedan', [1.85, 1.5, 4.2], -18.9, 33, 'metal', Math.PI / 2],
      ['sedan', 'Parked sedan', [1.85, 1.5, 4.2], 29.6, -43, 'metal', 0.12],
      ['container', 'Freight container', [2.6, 2.65, 6.1], 19, 48, 'metal', Math.PI / 2],
      ['container', 'Freight container', [2.6, 2.65, 6.1], 19, 53, 'metal', Math.PI / 2],
      ['container', 'Quayside container', [2.6, 2.65, 6.1], 28, -16, 'metal', 0],
      ['barrier', 'Construction barricade', [1.55, 1.13, .68], -1.2, 24, 'wood', -0.14],
      ['barrier', 'Construction barricade', [1.55, 1.13, .68], 10.8, 16, 'wood', 0.1],
      ['cone', 'Traffic cone', [.45, .64, .45], -2.3, 23.7, 'wood', 0],
      ['cone', 'Traffic cone', [.45, .64, .45], .27, 24.1, 'wood', 0],
      ['bench', 'Park bench', [1.9, .89, .64], -24, 1.5, 'wood', 0.1],
      ['bench', 'Park bench', [1.9, .89, .64], -29, 12.5, 'wood', 0.24],
      ['desk', 'Dispatch desk', [1.38, .78, .69], 10.5, -15.5, 'wood', 0],
      ['chair', 'Dispatch chair', [.7, 1.1, .72], 10.8, -16.6, 'wood', 0.15],
      ['vent', 'Air handling unit', [1.1, .75, .74], 22.2, -12.7, 'metal', 0.1],
    ];
    for (const [model, label, size, x, z, kind, yaw] of payloads) {
      const base = x > 9 && x < 23 && z > -25.5 && z < -10.5 ? GRADE + .28 : getTerrainHeight(x, z);
      this.part(label, size, x, base + size[1] / 2 + .02, z, PANEL, kind, false, undefined, model, yaw);
    }
    for (const [x, z] of [[-8.1, 23], [-6.8, 22.2], [4.7, 19.4], [10.8, -19], [14, -18], [21, 48], [71, -12]]) {
      const y = getTerrainHeight(x, z) + (z < -10 && x > 8 && x < 25 ? .28 : 0);
      this.part('Timber cargo box', [.68, .67, .68], x, y + .39, z, PANEL, 'wood', false, undefined, 'crate', z * .09);
    }
  }
}
