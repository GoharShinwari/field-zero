import { LEGACY_VALLEY } from './districtLayout';
import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { AssetBank } from './assetLoader';
import { CONFIG, PropMaterialKind } from './config';
import { districtColliders, districtPropAssembly, DISTRICT_PROPS } from './districtProps';
import { getOuterMaterialId } from './materials';
import { assemblyFromConvexPoly, buildGroupFromAssembly, disposeGroupGeometries, prepareVisualAssemblyFromObject, VisualAssembly } from './meshSlicer';
import { PhysicsRegistry } from './physics';
import { createBoulderPoly, createBoxPoly } from './slicer';
import { waterAt } from './terrain';
import { REGIONS, VALLEY, WORLD_BOUNDS } from './worldLayout';

export const OBJECTS = {
  crate: { name: 'Wooden crate', group: 'Props', kind: 'wood', scale: 1 },
  barrel: { name: 'Barrel', group: 'Props', kind: 'wood', scale: .95 },
  chair: { name: 'Chair', group: 'Props', kind: 'wood', scale: .83 },
  table: { name: 'Table', group: 'Props', kind: 'wood', scale: .9 },
  crate_metal: { name: 'Metal crate', group: 'Materials', kind: 'metal', scale: 1 },
  wood_logs: { name: 'Timber logs', group: 'Materials', kind: 'wood', scale: .9 },
  stone: { name: 'Loose stone', group: 'Materials', kind: 'concrete', scale: .58 },
  block: { name: 'Stone block', group: 'Training', kind: 'concrete', scale: 1.16 },
} as const satisfies Record<string, { name: string; group: string; kind: PropMaterialKind; scale: number }>;

export const SPAWN_OBJECTS = LEGACY_VALLEY ? OBJECTS : { ...OBJECTS, ...DISTRICT_PROPS };
export type ObjectKey = keyof typeof OBJECTS | keyof typeof DISTRICT_PROPS;
export type ValleySetup = 'quiet' | 'training' | 'falling' | 'motor-pool' | 'mixed';
export interface PlacementChoice { key: ObjectKey; drop: number; scale?: number; quantity?: number }
const clusterSlots = [[0, 0], [-1, 0], [1, 0], [0, -1], [-1, -1], [1, -1]] as const;

export class ObjectPlacement {
  private readonly assemblies = new Map<string, VisualAssembly>();
  private readonly origin = new THREE.Vector3();
  private readonly ray = new THREE.Vector3();
  private readonly rotation = new THREE.Quaternion();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly validMat = new THREE.MeshBasicMaterial({ color: 0xd9e5b5, transparent: true, opacity: .48, depthWrite: false });
  private readonly invalidMat = new THREE.MeshBasicMaterial({ color: 0xd08c78, transparent: true, opacity: .44, depthWrite: false });
  private ghosts: THREE.Group[] = [];
  private readonly positions = clusterSlots.map(() => new THREE.Vector3());
  private choice?: PlacementChoice;
  private yaw = 0;
  private valid = false;

  constructor(private scene: THREE.Scene, private physics: PhysicsRegistry, private assets: AssetBank) {}

  public get active(): boolean { return this.choice !== undefined; }

  private assembly(key: ObjectKey, scale = 1): VisualAssembly {
    const cacheKey = key + '/' + scale;
    const cached = this.assemblies.get(cacheKey);
    if (cached) return cached;
    if (key in DISTRICT_PROPS && this.assets.district) {
      const assembly = districtPropAssembly(this.assets.district, key as keyof typeof DISTRICT_PROPS, scale);
      this.assemblies.set(cacheKey, assembly);
      return assembly;
    }
    const original = OBJECTS[key as keyof typeof OBJECTS];
    const { kind } = original;
    scale *= original.scale;
    const mat = getOuterMaterialId(kind);
    const model = this.assets.props[key] ?? this.assets.furniture[key];
    const assembly = model
      ? prepareVisualAssemblyFromObject(model, kind, scale, false, 'bounds_center').assembly
      : assemblyFromConvexPoly(key === 'stone' ? createBoulderPoly(scale, mat, 138) : createBoxPoly(scale, scale, scale, mat));
    this.assemblies.set(cacheKey, assembly);
    return assembly;
  }

  public begin(choice: PlacementChoice): void {
    this.cancel();
    this.choice = choice;
    const assembly = this.assembly(choice.key, choice.scale);
    this.ghosts = clusterSlots.slice(0, choice.quantity ?? 1).map(() => {
      const ghost = buildGroupFromAssembly(assembly);
      ghost.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.material = this.invalidMat;
          obj.castShadow = false;
          obj.receiveShadow = false;
        }
      });
      ghost.visible = false;
      this.scene.add(ghost);
      return ghost;
    });
  }

  public rotate(turn: number): void { this.yaw += turn * Math.PI / 12; }

  public cancel(): void {
    for (const ghost of this.ghosts) {
      ghost.removeFromParent();
      disposeGroupGeometries(ghost);
    }
    this.ghosts.length = 0;
    this.choice = undefined;
    this.yaw = 0;
    this.valid = false;
  }

  public update(camera: THREE.Camera, eye: THREE.Vector3, player: RAPIER.Collider): string {
    if (!this.choice || !this.ghosts.length) return '';
    this.valid = false;
    const world = this.physics.world;
    camera.getWorldDirection(this.ray);
    this.origin.copy(camera.position);
    const hit = world.castRayAndGetNormal(new RAPIER.Ray(this.origin, this.ray), 22, true,
      undefined, undefined, player);
    if (!hit) {
      for (const ghost of this.ghosts) ghost.visible = false;
      return 'Aim at a clear surface';
    }
    const assembly = this.assembly(this.choice.key, this.choice.scale);
    const floor = this.origin.addScaledVector(this.ray, hit.timeOfImpact);
    this.rotation.setFromAxisAngle(this.up, this.yaw);
    const half = assembly.max.clone().sub(assembly.min).multiplyScalar(.5);
    const shape = new RAPIER.Cuboid(half.x, half.y, half.z);
    const offset = assembly.max.clone().add(assembly.min).multiplyScalar(.5).applyQuaternion(this.rotation);
    const fromEye = floor.clone().sub(eye);
    const distance = fromEye.length();
    const visible = distance < 15 && !world.castRay(new RAPIER.Ray(eye, fromEye.normalize()),
      Math.max(0, distance - .11), true, undefined, undefined, player);
    let reason = this.physics.getDynamicBodyCount() + this.ghosts.length > CONFIG.slicer.maxDynamicBodies ?
      'Object limit reached' : visible ? '' : 'Too far away or blocked';
    for (const [index, ghost] of this.ghosts.entries()) {
      const [dx, dz] = clusterSlots[index];
      const foot = new THREE.Vector3(dx * (half.x * 2 + .55), 0, dz * (half.z * 2 + .65))
        .applyQuaternion(this.rotation).add(floor);
      const support = index === 0 ? hit : world.castRayAndGetNormal(new RAPIER.Ray(foot.clone().setY(floor.y + 1),
        { x: 0, y: -1, z: 0 }), 2.75, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, player);
      if (index !== 0 && support) foot.y += 1 - support.timeOfImpact;
      const position = this.positions[index].copy(foot);
      position.y += -assembly.min.y + .095 + this.choice.drop;
      ghost.position.copy(position);
      ghost.quaternion.copy(this.rotation);
      ghost.visible = true;
      const center = position.clone().add(offset);
      if (reason) continue;
      const toward = foot.clone().sub(eye);
      const reach = toward.length();
      if (Math.max(Math.abs(center.x), Math.abs(center.z)) + Math.hypot(half.x, half.z) > WORLD_BOUNDS.innerEdge ||
        center.y + half.y > CONFIG.flight.altitudeLimit) reason = 'Outside the playable area';
      else if (index && (reach > 17 || world.castRay(new RAPIER.Ray(eye, toward.normalize()),
        Math.max(0, reach - .14), true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, player))) reason = 'The group needs a clear approach';
      else if (waterAt(foot.x, foot.z) && foot.y < VALLEY.waterLevel + .025) reason = 'Choose a dry surface';
      else if (!support || support.normal.y < .72) reason = 'Choose a level surface';
      else if (world.intersectionWithShape(center, this.rotation, shape) || this.physics.solidVolumeAt(center) ||
        (this.choice.drop && world.castShape(center, this.rotation, { x: 0, y: -1, z: 0 }, shape, .01, this.choice.drop, true))) {
        reason = 'Not enough room';
      }
    }
    this.valid = !reason;
    for (const ghost of this.ghosts) ghost.traverse((obj) => {
      if (obj instanceof THREE.Mesh) obj.material = this.valid ? this.validMat : this.invalidMat;
    });
    return reason || (this.ghosts.length > 1 ? `Click to spawn ${this.ghosts.length} objects` : 'Click to spawn');
  }

  public confirm(): boolean {
    if (!this.choice || !this.valid) return false;
    const spawned = [];
    try {
      for (const position of this.positions.slice(0, this.ghosts.length)) {
        const entity = this.spawn(this.choice.key, position, this.rotation, this.choice.scale);
        if (!entity) break;
        spawned.push(entity);
      }
    } catch (error) {
      for (const entity of spawned) this.physics.removeSliceable(entity);
      this.physics.refreshSceneQueries();
      throw error;
    }
    if (spawned.length !== this.ghosts.length) {
      for (const entity of spawned) this.physics.removeSliceable(entity);
      this.physics.refreshSceneQueries();
      return false;
    }
    for (const entity of spawned) this.physics.markEntityOrigin(entity, 'sandbox');
    this.cancel();
    this.physics.refreshSceneQueries();
    return true;
  }

  public clearNearby(center: THREE.Vector3, radius: number): number {
    const roots = new Set<number>();
    const within = (position: THREE.Vector3) => position.distanceToSquared(center) <= radius * radius;
    for (const entity of this.physics.entities.values()) {
      const record = this.physics.lineage.get(entity.id);
      const root = record && this.physics.lineage.get(record.rootId);
      if (root?.origin === 'sandbox' && within(entity.currPos)) roots.add(root.ref.id);
    }
    for (const root of this.physics.lineage.values()) {
      if (root.origin === 'sandbox' && !root.alive && root.fusionOwner === undefined && within(root.originalPos)) roots.add(root.ref.id);
    }
    if (!roots.size) return 0;
    for (const entity of this.physics.entities.values()) {
      const record = this.physics.lineage.get(entity.id);
      if (record && roots.has(record.rootId)) this.physics.removeSliceable(entity);
    }
    this.physics.lineage.forgetRoots(roots);
    this.physics.topologyVersion++;
    this.physics.refreshSceneQueries();
    return roots.size;
  }

  private spawn(key: ObjectKey, position: THREE.Vector3, rotation: THREE.Quaternion, scale = 1) {
    const districtKey = key as keyof typeof DISTRICT_PROPS;
    const prop = DISTRICT_PROPS[districtKey];
    const entry = prop ?? OBJECTS[key as keyof typeof OBJECTS];
    const colliders = prop && districtColliders([prop.size[0] * scale, prop.size[1] * scale, prop.size[2] * scale],
      prop.kind, districtKey, false, scale ** 3);
    return this.physics.spawnVisualSliceable(this.assembly(key, scale), entry.kind, position, rotation,
      undefined, undefined, false, false, undefined, colliders, entry.name);
  }

  public buildSetup(setup: ValleySetup, floorAt: (x: number, z: number) => number): void {
    if (setup === 'quiet') return;
    const [fx, fz] = LEGACY_VALLEY ? REGIONS.field.center : [10, 40];
    if (!LEGACY_VALLEY && (setup === 'motor-pool' || setup === 'mixed')) {
      const items = setup === 'motor-pool'
        ? ['sedan', 'hatchback', 'delivery', 'van', 'loader', 'barrier'] as const
        : ['block', 'chair', 'crate_metal', 'tire', 'bookcase', 'container'] as const;
      for (const [i, key] of items.entries()) {
        const x = 3 + i % 3 * 4.1;
        const z = 39 + Math.floor(i / 3) * 7.4;
        this.spawn(key, new THREE.Vector3(x, floorAt(x, z) - this.assembly(key).min.y + .08, z), new THREE.Quaternion());
      }
      return;
    }
    const layout = [[-6,-3],[-3,-3],[0,-3],[3,-3],[6,-3],[-4,1],[0,1],[4,1]];
    for (let i = 0; i < layout.length; i++) {
      const x = fx + layout[i][0], z = fz + layout[i][1];
      const key = i % 3 === 0 ? 'crate' : i % 2 === 0 ? 'block' : 'barrel';
      const y = floorAt(x, z) - this.assembly(key).min.y + (setup === 'falling' ? 5 + i * .9 : .02);
      const entity = this.spawn(key, new THREE.Vector3(x, y, z),
        new THREE.Quaternion().setFromAxisAngle(this.up, i * .57));
      if (entity) this.physics.markAuthored(entity, `setup.${setup}.${i}`, getOuterMaterialId(OBJECTS[key].kind));
    }
  }
}
