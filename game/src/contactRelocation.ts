import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import type { ActorKey, PhysicalActor } from './actorInteractions';
import { CONFIG } from './config';
import type { EntityRef } from './lineage';
import type { PhysicsRegistry, SliceableEntity } from './physics';
import type { PlayerController } from './player';
import { collisionPosesOverlap, findPoseObstruction } from './restorationGeometry';
import type { ResolvedDestination } from './relocation';
import { getTerrainHeight, isInWaterZone } from './terrain';

export type ContactPassenger =
  | { ref: EntityRef; label: string }
  | { key: ActorKey; label: string };

export interface ContactRules {
  passenger: ContactPassenger;
  maxMass: number;
  maxDimension: number;
  permitsActor: (actor: PhysicalActor) => boolean;
}

const SOLIDS = RAPIER.QueryFilterFlags.EXCLUDE_SENSORS;
const CONTACT_REACH = 3.25;

export function passengerAtCrosshair(physics: PhysicsRegistry, player: PlayerController): ContactPassenger | undefined {
  const origin = new THREE.Vector3();
  const direction = new THREE.Vector3();
  player.getCameraOriginAndDir(origin, direction);
  const eye = player.getEyePosition();
  const hit = physics.world.castRay(new RAPIER.Ray(origin, direction),
    origin.distanceTo(eye) + CONTACT_REACH, true, SOLIDS, undefined, player.getCollider(), player.getBody());
  if (!hit) return undefined;
  const actor = physics.actors?.fromCollider(hit.collider);
  if (actor) return { key: actor.key, label: actor.label };
  const entity = physics.getEntityByCollider(hit.collider);
  if (entity) return { ref: physics.getEntityRef(entity), label: entity.label ?? 'Physical object' };
  return undefined;
}

export function prepareContact(physics: PhysicsRegistry, player: PlayerController, rules: ContactRules) {
  const { passenger } = rules;
  const entity = 'ref' in passenger ? physics.resolveEntityRef(passenger.ref) : undefined;
  const actor = 'key' in passenger ? physics.actors?.get(passenger.key) : undefined;
  const body = entity?.body ?? actor?.collider.parent();
  if (!body?.isValid() || (!entity && !actor)) return { error: 'Passenger is unavailable' } as const;
  const eye = player.getEyePosition();
  const colliders = entity?.colliders ?? [actor!.collider];
  const point = colliders.reduce<THREE.Vector3 | undefined>((nearest, collider) => {
    const projection = collider.projectPoint(eye, true);
    if (!projection) return nearest;
    const candidate = new THREE.Vector3().copy(projection.point);
    return !nearest || eye.distanceToSquared(candidate) < eye.distanceToSquared(nearest) ? candidate : nearest;
  }, undefined);
  if (!point || point.distanceTo(eye) > CONTACT_REACH) return { error: 'Move closer to the passenger' } as const;
  const line = point.clone().sub(eye);
  const length = line.length();
  if (length > .09 && physics.world.castRay(new RAPIER.Ray(eye, line.divideScalar(length)), length - .07,
    true, SOLIDS, undefined, player.getCollider(), player.getBody(), (collider) => collider.parent()?.handle !== body.handle)) {
    return { error: 'Passenger contact is blocked' } as const;
  }
  if (actor && !rules.permitsActor(actor)) return { error: 'Passenger cannot travel under current rules' } as const;
  if (entity && (entity.isFixed || !body.isDynamic() || entity.temporallyFrozen || physics.isSupportNodeIntact(entity.supportNodeId) ||
    physics.getHeldEntityId() === entity.id)) return { error: 'Select a loose object or eligible actor' } as const;
  if (physics.hasBodyJoints(body)) return { error: 'Passenger is attached by a joint' } as const;
  if (entity && (body.mass() > rules.maxMass || Math.max(...entity.assembly.max.clone().sub(entity.assembly.min).toArray()) > rules.maxDimension ||
    colliders.length > CONFIG.swap.maxShapesPerBody)) return { error: 'Passenger exceeds size or mass limits' } as const;
  return { entity, actor, body };
}

export interface PassengerMove {
  position: THREE.Vector3;
  origin: THREE.Vector3;
  radius: number;
  apply: (keepMomentum: boolean) => boolean;
  rollback: () => void;
}

export function planContactMove(physics: PhysicsRegistry, player: PlayerController, rules: ContactRules,
  destination: ResolvedDestination, held?: { entity: SliceableEntity }): { error: string } | { move: PassengerMove } {
  const prepared = prepareContact(physics, player, rules);
  if ('error' in prepared) return { error: prepared.error! };
  const { entity, actor, body } = prepared;
  if (entity && destination.supportEntityId === entity.id) return { error: 'Passenger cannot also support the destination' };
  const origin = new THREE.Vector3().copy(body.translation());
  const position = origin.clone().add(destination.center).sub(player.getCenterPos());
  const quat = new THREE.Quaternion().copy(body.rotation());
  const radius = entity?.assembly.boundingRadius ?? actor!.collider.radius() + actor!.collider.halfHeight();
  const limit = CONFIG.world.halfSize - CONFIG.teleport.edgeInset;
  if (Math.abs(position.x) + radius > limit || Math.abs(position.z) + radius > limit ||
    position.y + radius > getTerrainHeight(position.x, position.z) + CONFIG.teleport.altitudeLimit ||
    position.y < getTerrainHeight(position.x, position.z) ||
    (isInWaterZone(position.x, position.z) && position.y < CONFIG.world.waterLevel + .25)) {
    return { error: 'Passenger destination is outside safe bounds' };
  }
  const colliders = entity ? physics.describeColliders(entity) : [new RAPIER.ColliderDesc(actor!.collider.shape)];
  if (findPoseObstruction(physics, colliders, position, quat, new Set(), .035, (collider) => {
    const handle = collider.parent()?.handle;
    return handle !== body.handle && handle !== player.getBody().handle && (!held || handle !== held.entity.body.handle);
  })) return { error: 'Passenger has no room at arrival' };
  const incoming = { colliders, pos: position, quat };
  if (collisionPosesOverlap(incoming, {
    colliders: [new RAPIER.ColliderDesc(player.getCollider().shape)], pos: destination.center, quat: new THREE.Quaternion(),
  }, .015) || (held && destination.carryPose && collisionPosesOverlap(incoming, {
    colliders: physics.describeColliders(held.entity), pos: destination.carryPose.position, quat: destination.carryPose.quaternion,
  }, .015))) return { error: 'Passengers overlap at arrival' };

  const velocity = new THREE.Vector3().copy(actor && !body.isDynamic() ? actor.vel : body.linvel());
  const angular = new THREE.Vector3().copy(body.angvel());
  const zero = new THREE.Vector3();
  const move = (target: THREE.Vector3, linear: THREE.Vector3, spin: THREE.Vector3): boolean => {
    if (actor && !physics.actors?.relocate(actor, target, linear)) return false;
    if (entity) {
      body.setTranslation(target, true);
      body.setLinvel(linear, true);
      entity.currPos.copy(target);
      entity.currQuat.copy(quat);
      physics.syncEntityInterpolation(entity);
    }
    if (body.isDynamic()) body.setAngvel(spin, true);
    return true;
  };
  return { move: { position, origin, radius,
    apply: (keepMomentum) => move(position, keepMomentum ? velocity : zero, keepMomentum ? angular : zero),
    rollback: () => { move(origin, velocity, angular); physics.refreshSceneQueries(); },
  } };
}
