import * as THREE from 'three';
import { CONFIG } from './config';
import { combineVisualAssemblies } from './meshSlicer';
import type { PhysicsRegistry, SliceableEntity } from './physics';
import { poseBlocked } from './restorationGeometry';

const CONTACT_MARGIN = .19;

export function fusionCandidate(physics: PhysicsRegistry, entity: SliceableEntity | undefined): entity is SliceableEntity {
  if (!entity || entity.isFixed || entity.isFragment || entity.supportNodeId || entity.scaleState ||
    !physics.canManipulateMatter(entity) || physics.hasBodyJoints(entity.body)) return false;
  const record = physics.lineage.get(entity.id);
  return record?.rootId === entity.id && record.alive && !record.fusionMembers && record.fusionOwner === undefined;
}

export function fuseTouchingBodies(physics: PhysicsRegistry, first: SliceableEntity, second: SliceableEntity):
  { entity: SliceableEntity } | { error: string } {
  if (first === second || !fusionCandidate(physics, first) || !fusionCandidate(physics, second)) {
    return { error: 'Choose two intact loose objects' };
  }
  if (first.kind !== second.kind || first.assembly.impactMaterial !== second.assembly.impactMaterial ||
    first.environmentMaterial?.surface !== second.environmentMaterial?.surface) {
    return { error: 'Fusion needs matching materials' };
  }
  const compatible = first.colliders.some((a) => second.colliders.some((b) =>
    a.contactCollider(b, CONTACT_MARGIN) !== null));
  if (!compatible) return { error: 'Bring the objects into contact first' };
  if (first.colliders.length + second.colliders.length > CONFIG.swap.maxShapesPerBody ||
    first.assembly.boundingRadius + second.assembly.boundingRadius > 7.5) {
    return { error: 'The fused assembly would be too large' };
  }
  const aMass = first.body.mass();
  const bMass = second.body.mass();
  const weight = bMass / (aMass + bMass);
  if (!Number.isFinite(weight)) return { error: 'Fusion needs two finite-mass objects' };
  const origin = new THREE.Vector3().copy(first.body.translation()).lerp(new THREE.Vector3().copy(second.body.translation()), weight);
  const rotation = new THREE.Quaternion();
  const parts = [first, second].map((entity) => ({
    id: entity.id,
    assembly: entity.assembly,
    offset: new THREE.Vector3().copy(entity.body.translation()).sub(origin),
    rotation: new THREE.Quaternion().copy(entity.body.rotation()),
  }));
  const assembly = combineVisualAssemblies(parts);
  const colliders = [first, second].flatMap((entity, index) =>
    physics.describeColliders(entity).map((desc) => {
      const part = parts[index];
      const offset = new THREE.Vector3().copy(desc.translation).applyQuaternion(part.rotation).add(part.offset);
      desc.setTranslation(offset.x, offset.y, offset.z);
      return desc.setRotation(new THREE.Quaternion().copy(desc.rotation).premultiply(part.rotation));
    }));
  const linear = new THREE.Vector3().copy(first.body.linvel()).lerp(new THREE.Vector3().copy(second.body.linvel()), weight);
  const angular = new THREE.Vector3().copy(first.body.angvel()).lerp(new THREE.Vector3().copy(second.body.angvel()), weight);
  let fused: SliceableEntity | null;
  try {
    fused = physics.spawnVisualSliceable(assembly, first.kind, origin, rotation, linear, angular,
      false, false, undefined, colliders, 'Fused ' + first.kind + ' assembly');
  } catch {
    fused = null;
  }
  if (!fused) return { error: 'Could not build the compound body' };
  const root = physics.lineage.get(fused.id)!;
  root.origin = 'fusion';
  root.fusionMembers = parts.map(({ id, offset, rotation: localRotation }) => ({ id, offset, rotation: localRotation }));
  fused.environmentMaterial = root.environmentMaterial = first.environmentMaterial;
  for (const source of [first, second]) {
    physics.removeSliceable(source);
    physics.lineage.get(source.id)!.fusionOwner = fused.id;
  }
  physics.refreshSceneQueries();
  return { entity: fused };
}

export function separateFusedBody(physics: PhysicsRegistry, fused: SliceableEntity): { entities: SliceableEntity[] } | { error: string } {
  const root = physics.lineage.get(fused.id);
  if (!root?.fusionMembers || !physics.canManipulateMatter(fused) || !fused.body.isDynamic() || fused.scaleState ||
    physics.hasBodyJoints(fused.body)) return { error: 'Aim at an intact, unscaled fused assembly' };
  if (physics.getDynamicBodyCount() + root.fusionMembers.length - 1 > CONFIG.slicer.maxDynamicBodies) {
    return { error: 'The dynamic-body limit would be exceeded' };
  }
  const position = new THREE.Vector3().copy(fused.body.translation());
  const rotation = new THREE.Quaternion().copy(fused.body.rotation());
  const linear = new THREE.Vector3().copy(fused.body.linvel());
  const angular = new THREE.Vector3().copy(fused.body.angvel());
  const ignored = new Set([fused.id]);
  const plans = [];
  for (const member of root.fusionMembers) {
    const record = physics.lineage.get(member.id);
    if (!record?.assembly || !record.colliderDescs || record.alive || record.fusionOwner !== fused.id ||
      physics.entities.has(member.id)) return { error: 'An original component is unavailable' };
    const offset = member.offset.clone().applyQuaternion(rotation);
    const pos = position.clone().add(offset);
    const quat = member.rotation.clone().premultiply(rotation);
    if (poseBlocked(physics, record.colliderDescs, pos, quat, ignored, .045)) {
      return { error: 'Clear the space around the assembly first' };
    }
    plans.push({ record, pos, quat, velocity: angular.clone().cross(offset).add(linear) });
  }
  const before = physics.lineage.snapshot();
  const entities: SliceableEntity[] = [];
  for (const { record, pos, quat, velocity } of plans) {
    let entity: SliceableEntity | null;
    const tags = record.environmentMaterial;
    try {
      entity = physics.spawnVisualSliceable(record.assembly!, record.kind, pos, quat,
        velocity, angular, false, false, undefined, record.colliderDescs, record.label,
        { id: record.ref.id, generation: record.maxGeneration + 1 });
    } catch {
      entity = null;
    }
    if (!entity) {
      for (const staged of entities) physics.removeSliceable(staged);
      physics.lineage.restore(before);
      physics.refreshSceneQueries();
      return { error: 'Could not restore the original components' };
    }
    entity.environmentMaterial = record.environmentMaterial = tags;
    entity.placementId = record.placementId;
    record.fusionOwner = undefined;
    entities.push(entity);
  }
  physics.removeSliceable(fused);
  root.fusionMembers = undefined;
  physics.refreshSceneQueries();
  return { entities };
}
