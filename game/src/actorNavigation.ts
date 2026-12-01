import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import type { PhysicalActor } from './actorInteractions';
import { CONFIG } from './config';
import { inDistrictStreet, LEGACY_VALLEY } from './districtLayout';
import type { PhysicsRegistry } from './physics';
import { waterAt } from './terrain';

export function localWaypoint(near: THREE.Vector3, ground: (x: number, z: number, y: number) => number,
  radius = 19): THREE.Vector3 {
  const edge = CONFIG.world.halfSize - 10;
  for (let attempt = 0; attempt < 8; attempt++) {
    const angle = Math.random() * Math.PI * 2;
    const reach = 5 + Math.random() * (radius - 5);
    const x = THREE.MathUtils.clamp(near.x + Math.cos(angle) * reach, -edge, edge);
    const z = THREE.MathUtils.clamp(near.z + Math.sin(angle) * reach, -edge, edge);
    if (waterAt(x, z) || (!LEGACY_VALLEY && attempt < 5 && !inDistrictStreet(x, z, 8))) continue;
    const y = ground(x, z, near.y + 3) + .9;
    if (Math.abs(y - near.y) < Math.max(2, reach * .35)) return new THREE.Vector3(x, y, z);
  }
  return near.clone();
}

export function walkBlocked(physics: PhysicsRegistry, actor: PhysicalActor, direction: THREE.Vector3,
  distance = 1.25 * actor.scale, solidFilter?: (collider: RAPIER.Collider) => boolean): boolean {
  const x = actor.pos.x + direction.x * distance;
  const z = actor.pos.z + direction.z * distance;
  if (!solidFilter && waterAt(x, z) && actor.pos.y - .9 * actor.scale < 1.15) return true;
  return physics.world.castRay(new RAPIER.Ray(actor.pos, direction), Math.max(.1, distance), true,
    RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, actor.collider, undefined, solidFilter) !== null;
}
