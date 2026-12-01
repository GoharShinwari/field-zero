import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { CONFIG } from './config';
import { PhysicsRegistry } from './physics';
import { getTerrainHeight } from './terrain';
import { WORLD_BOUNDS } from './worldLayout';

// Arena boundary boxes are two meters thick on the playable side of the map edge.
export const phaseEdge = WORLD_BOUNDS.innerEdge - CONFIG.player.capsuleRadius + 0.02;
export const phaseUpright = { x: 0, y: 0, z: 0, w: 1 };
export const phaseFootOffset = CONFIG.player.capsuleHalfHeight + CONFIG.player.capsuleRadius;
const down = { x: 0, y: -1, z: 0 };
const skin = 0.025;
const radius = CONFIG.player.capsuleRadius;
const walkableY = Math.cos(47 * Math.PI / 180);
const footprint = [[0, 0], [0.65, 0], [-0.65, 0], [0, 0.65], [0, -0.65]];

export function phaseTerrainHeight(physics: PhysicsRegistry, x: number, z: number): number {
  const approximate = getTerrainHeight(x, z);
  const origin = approximate + 12;
  const hit = physics.world.castRay(new RAPIER.Ray({ x, y: origin, z }, down), 24, false,
    RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, undefined, (col) => physics.isTerrain(col));
  return hit ? origin - hit.timeOfImpact : approximate;
}

export function phaseUnderground(physics: PhysicsRegistry, center: THREE.Vector3): boolean {
  return footprint.some(([u, v]) => {
    const x = u * radius;
    const z = v * radius;
    const bottom = center.y - CONFIG.player.capsuleHalfHeight - Math.sqrt(radius * radius - x * x - z * z);
    return bottom < phaseTerrainHeight(physics, center.x + x, center.z + z) - skin;
  });
}

export function phaseBounds(center: THREE.Vector3, surface: number, depth: number): boolean {
  return Math.abs(center.x) <= phaseEdge + 0.001 && Math.abs(center.z) <= phaseEdge + 0.001
    && center.y >= surface - depth + phaseFootOffset - 0.001
    && center.y <= surface + CONFIG.teleport.altitudeLimit + 0.001;
}

export function phaseSupport(
  physics: PhysicsRegistry, x: number, z: number, feet: number, fall: number, rise: number, terrainOnly = false
): number | undefined {
  const origin = feet + rise + 0.06;
  let support: number | undefined;
  physics.world.intersectionsWithRay(new RAPIER.Ray({ x, y: origin, z }, down),
    rise + 0.06 + fall + 0.055, false, (hit) => {
      if (hit.normal.y < walkableY || (!physics.isTerrain(hit.collider) && hit.collider.containsPoint({ x, y: origin, z }))) return true;
      // The capsule's rounded foot meets a slope slightly above its center-line hit.
      const height = origin - hit.timeOfImpact + radius * (1 / hit.normal.y - 1) + 0.022;
      if (height <= feet + rise + 0.035 && height >= feet - fall - 0.055
        && (support === undefined || height > support)) support = height;
      return true;
    }, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, undefined,
    (col) => terrainOnly ? physics.isTerrain(col) : physics.isPhaseSupport(col));
  return support;
}

export function phaseBlocker(
  physics: PhysicsRegistry, position: THREE.Vector3, rotation: RAPIER.Rotation, shape: RAPIER.Shape,
  originalGroups: number, ownBody: RAPIER.RigidBody, otherBody?: RAPIER.RigidBody
): RAPIER.Collider | undefined {
  let blocker: RAPIER.Collider | undefined;
  physics.world.intersectionsWithShape(position, rotation, shape, (col) => {
    const contact = col.contactShape(shape, position, rotation, 0);
    if (contact && contact.distance >= -0.012) return true;
    blocker = col;
    return false;
  }, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, originalGroups, undefined, ownBody,
  (col) => otherBody === undefined || col.parent()?.handle !== otherBody.handle);
  return blocker ?? physics.solidVolumeAt(position);
}
