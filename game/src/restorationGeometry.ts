import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { buildGroupFromAssembly, disposeGroupGeometries, type VisualAssembly } from './meshSlicer';
import type { PhysicsRegistry } from './physics';
import type { PlayerController } from './player';

interface CollisionPose {
  colliders: RAPIER.ColliderDesc[];
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
}

function worldShapePose(desc: RAPIER.ColliderDesc, pos: THREE.Vector3, quat: THREE.Quaternion) {
  return {
    center: new THREE.Vector3().copy(desc.translation).applyQuaternion(quat).add(pos),
    rotation: new THREE.Quaternion().copy(desc.rotation).premultiply(quat),
  };
}

export function collisionPosesOverlap(a: CollisionPose, b: CollisionPose, tolerance: number): boolean {
  for (const left of a.colliders) {
    const { center, rotation } = worldShapePose(left, a.pos, a.quat);
    for (const right of b.colliders) {
      const other = worldShapePose(right, b.pos, b.quat);
      const contact = left.shape.contactShape(center, rotation, right.shape, other.center, other.rotation, 0);
      if (contact && contact.distance < -tolerance) return true;
    }
  }
  return false;
}

export function aimAtWorld(physics: PhysicsRegistry, player: PlayerController, range: number) {
  const origin = new THREE.Vector3();
  const direction = new THREE.Vector3();
  player.getCameraOriginAndDir(origin, direction);
  const ray = new RAPIER.Ray(origin, direction);
  const hit = physics.world.castRay(ray, range + player.orbitDist, true,
    RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, player.getCollider(), player.getBody());
  const point = hit ? origin.clone().addScaledVector(direction, hit.timeOfImpact) : null;
  if (point && point.distanceTo(player.getEyePosition()) > range) return { ray, hit: null, point: null };
  if (point && hit) {
    const eye = player.getEyePosition();
    const sight = point.clone().sub(eye);
    const distance = sight.length();
    if (distance > 0.12 && physics.world.castRay(new RAPIER.Ray(eye, sight.divideScalar(distance)),
      distance - 0.10, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined,
      player.getCollider(), player.getBody(), (collider) =>
        collider.handle !== hit.collider.handle &&
        (!hit.collider.parent() || collider.parent()?.handle !== hit.collider.parent()?.handle))) {
      return { ray, hit: null, point: null };
    }
  }
  return { ray, hit, point };
}

export function findPoseObstruction(
  physics: PhysicsRegistry,
  descs: RAPIER.ColliderDesc[],
  position: THREE.Vector3,
  rotation: THREE.Quaternion,
  ignoredIds: ReadonlySet<number>,
  tolerance = 0.035,
  filter?: (collider: RAPIER.Collider) => boolean
): RAPIER.Collider | undefined {
  for (const desc of descs) {
    const { center, rotation: quat } = worldShapePose(desc, position, rotation);
    const overlaps: RAPIER.Collider[] = [];
    physics.world.intersectionsWithShape(center, quat, desc.shape, (collider) => {
      const entity = physics.getEntityByCollider(collider);
      if ((!entity || !ignoredIds.has(entity.id)) && (!filter || filter(collider))) overlaps.push(collider);
      return true;
    }, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS);
    // Rapier's query callback borrows the collider set. Resolve contacts after it returns.
    for (const collider of overlaps) {
      const contact = collider.contactShape(desc.shape, center, quat, 0);
      if (contact && contact.distance < -tolerance) return collider;
    }
  }
  return undefined;
}

export function poseBlocked(
  physics: PhysicsRegistry,
  descs: RAPIER.ColliderDesc[],
  position: THREE.Vector3,
  rotation: THREE.Quaternion,
  ignoredIds: ReadonlySet<number>,
  tolerance = 0.035
): boolean {
  return findPoseObstruction(physics, descs, position, rotation, ignoredIds, tolerance) !== undefined;
}

export class AssemblyGhosts {
  private readonly group = new THREE.Group();
  private readonly material: THREE.MeshBasicMaterial;
  private readonly blockedMaterial: THREE.MeshBasicMaterial;
  private readonly meshes = new Map<number, { assembly: VisualAssembly; mesh: THREE.Group }>();

  constructor(scene: THREE.Scene, color: number, opacity: number) {
    const hdrColor = new THREE.Color(color).multiplyScalar(1.38);
    this.material = new THREE.MeshBasicMaterial({
      color: hdrColor,
      opacity: Math.min(0.75, opacity * 1.35),
      transparent: true,
      wireframe: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    this.blockedMaterial = new THREE.MeshBasicMaterial({
      color: 0xff7b62,
      opacity: Math.min(0.75, opacity * 1.35),
      transparent: true,
      wireframe: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    scene.add(this.group);
  }

  update(items: Iterable<{ id: number; assembly: VisualAssembly; pos: THREE.Vector3; quat: THREE.Quaternion; blocked?: boolean }>): void {
    const visible = new Set<number>();
    for (const item of items) {
      visible.add(item.id);
      let existing = this.meshes.get(item.id);
      if (existing?.assembly !== item.assembly) {
        this.remove(item.id);
        const mesh = buildGroupFromAssembly(item.assembly);
        this.group.add(mesh);
        existing = { assembly: item.assembly, mesh };
        this.meshes.set(item.id, existing);
      }
      const material = item.blocked ? this.blockedMaterial : this.material;
      if (existing.mesh.userData.ghostMaterial !== material) {
        existing.mesh.traverse((child) => {
          if (!(child instanceof THREE.Mesh)) return;
          child.material = material;
          child.castShadow = child.receiveShadow = false;
        });
        existing.mesh.userData.ghostMaterial = material;
      }
      existing.mesh.position.copy(item.pos);
      existing.mesh.quaternion.copy(item.quat);
    }
    for (const id of this.meshes.keys()) if (!visible.has(id)) this.remove(id);
  }

  clear(): void {
    for (const id of this.meshes.keys()) this.remove(id);
  }

  private remove(id: number): void {
    const existing = this.meshes.get(id);
    if (!existing) return;
    this.group.remove(existing.mesh);
    disposeGroupGeometries(existing.mesh);
    this.meshes.delete(id);
  }
}
