import * as THREE from 'three';
import { assemblyFromConvexPoly, createColliderDescsForAssembly, type VisualAssembly } from './meshSlicer';
import { getOuterMaterialId, MaterialId } from './materials';
import type { SliceableEntity } from './physics';
import { createBoxPoly, createPrismPoly, createWedgePoly } from './slicer';
import { getTerrainHeight } from './terrain';

export const MATTER_MODES = ['Disassembly', 'Reconstruction', 'Reshaping', 'Wave', 'Structure', 'Field'] as const;
export type MatterMode = typeof MATTER_MODES[number];
export const MATTER_TECHNIQUES = {
  Disassembly: ['Crack', 'Fracture', 'Disintegrate'],
  Reconstruction: ['Object', 'Terrain', 'Relocate', 'Mend'],
  Reshaping: ['Wall', 'Spike', 'Pillar', 'Platform', 'Ramp', 'Trench', 'Flatten'],
  Wave: ['Ruin', 'Restore', 'Spikes'],
  Structure: ['Ground Eruption', 'Reinforce', 'Normalize', 'Fusion'],
  Field: ['Dissolve', 'Rebuild', 'Brace'],
} as const;
export type TerrainForm = typeof MATTER_TECHNIQUES.Reshaping[number];
export const MATTER_COLORS = {
  Disassembly: 0xd7886a,
  Reconstruction: 0xffd589,
  Reshaping: 0x9fceb5,
  Wave: 0xdfc398,
  Structure: 0xafccea,
  Field: 0xbac1f2,
};

export function horizontalMatterAim(direction: THREE.Vector3, yaw: number): THREE.Vector3 {
  const forward = direction.clone().setY(0);
  if (forward.lengthSq() < 0.001) return new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
  return forward.normalize();
}

export function terrainForm(form: TerrainForm, point: THREE.Vector3, forward: THREE.Vector3, radius: number, height: number) {
  const side = new THREE.Vector3(-forward.z, 0, forward.x);
  const level = getTerrainHeight(point.x, point.z);
  return (x: number, z: number, current: number): number => {
    const dx = x - point.x, dz = z - point.z;
    const across = (dx * side.x + dz * side.z) / radius;
    const along = (dx * forward.x + dz * forward.z) / radius;
    const distance = Math.hypot(across, along);
    const down = (v: number, inner: number, outer: number) => 1 - THREE.MathUtils.smoothstep(Math.abs(v), inner, outer);
    switch (form) {
      case 'Wall': return height * down(across, .61, .93) * down(along, .12, .35);
      case 'Pillar': return height * down(distance, .22, .43);
      case 'Spike': return height * Math.max(0, 1 - distance / .6) ** 1.28;
      case 'Platform': return height * down(Math.max(Math.abs(across), Math.abs(along)), .37, .67);
      case 'Ramp': return height * down(across, .32, .57) * down(along, .64, .8) *
        THREE.MathUtils.clamp((along + .63) / 1.24, 0, 1);
      case 'Trench': return -height * down(across, .15, .35) * down(along, .53, .93);
      case 'Flatten': return (level - current) * down(distance, .55, 1);
    }
  };
}

export function formFromTerrain(form: TerrainForm, point: THREE.Vector3, forward: THREE.Vector3,
  radius: number, height: number) {
  const material = MaterialId.COBBLESTONE;
  const width = radius * 1.1;
  const narrow = Math.max(.85, radius * .18);
  const poly = form === 'Wall' ? createBoxPoly(width, height, narrow, material)
    : form === 'Pillar' ? createPrismPoly(narrow * .58, height, 7, material)
    : form === 'Spike' ? createPrismPoly(narrow * .75, height, 6, material, .055)
    : form === 'Platform' ? createBoxPoly(radius * .82, height * .55, radius * .72, material)
    : form === 'Ramp' ? createWedgePoly(radius * .68, height, radius * 1.23, material)
    : undefined;
  if (!poly) return undefined;
  const assembly = assemblyFromConvexPoly(poly);
  const colliders = createColliderDescsForAssembly(assembly, 'concrete', false);
  if (!colliders.length) return undefined;
  const quat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0),
    Math.atan2(-forward.x, -forward.z));
  const sample = new THREE.Vector3();
  let minGround = Infinity, maxGround = -Infinity;
  for (const x of [assembly.min.x, assembly.max.x]) {
    for (const z of [assembly.min.z, assembly.max.z]) {
      sample.set(x, 0, z).applyQuaternion(quat).add(point);
      const ground = getTerrainHeight(sample.x, sample.z);
      minGround = Math.min(minGround, ground);
      maxGround = Math.max(maxGround, ground);
    }
  }
  const pos = point.clone();
  pos.y = Math.max(maxGround, getTerrainHeight(point.x, point.z)) - assembly.min.y - .055;
  const keep = Math.hypot(assembly.max.x, assembly.max.z) + .3;
  const donorRadius = Math.max(keep + 2, radius * 1.32);
  const excavate = (x: number, z: number) => {
    const distance = Math.hypot(x - point.x, z - point.z);
    return -Math.max(1.5, height * .69) * THREE.MathUtils.smoothstep(distance, keep, keep + .6) *
      (1 - THREE.MathUtils.smoothstep(distance, donorRadius * .8, donorRadius));
  };
  return { assembly, colliders, pos, quat, excavate, donorRadius, steep: maxGround - minGround > .5 };
}

export function formObject(entity: SliceableEntity, form: TerrainForm, yaw: number) {
  if (form === 'Trench' || form === 'Flatten') return undefined;
  const material = getOuterMaterialId(entity.kind);
  // Normalize every form against its own unit volume so it uses the source object's volume.
  const make = (scale: number) => {
    switch (form) {
      case 'Wall': return createBoxPoly(2.1 * scale, 1.1 * scale, .42 * scale, material);
      case 'Platform': return createBoxPoly(1.7 * scale, .38 * scale, 1.65 * scale, material);
      case 'Ramp': return createWedgePoly(1.25 * scale, .83 * scale, 1.8 * scale, material);
      case 'Pillar': return createPrismPoly(.44 * scale, 1.95 * scale, 7, material);
      case 'Spike': return createPrismPoly(.55 * scale, 2 * scale, 6, material, .08);
    }
  };
  const unit = make(1);
  const scale = Math.cbrt(entity.assembly.volume / unit!.volume);
  if (!Number.isFinite(scale) || scale < 0.2 || scale > 4.5) return undefined;
  const assembly = assemblyFromConvexPoly(make(scale)!);
  const source = entity.assembly.components.reduce((a, b) => a.triCount >= b.triCount ? a : b);
  for (const part of assembly.components) part.material = source.material;
  assembly.impactMaterial = entity.assembly.impactMaterial;
  const colliders = createColliderDescsForAssembly(assembly, entity.kind, false);
  if (!colliders.length) return undefined;
  for (const collider of colliders) collider.setMass(entity.body.mass() / colliders.length);
  const rotation = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
  const position = entity.currPos.clone();
  position.y += lowestPoint(entity.assembly, entity.currQuat) - lowestPoint(assembly, rotation) + .025;
  return { assembly, pos: position, quat: rotation, colliders };
}

export function lowestPoint(assembly: VisualAssembly, rotation: THREE.Quaternion): number {
  const axis = new THREE.Vector3(0, 1, 0).applyQuaternion(rotation.clone().invert());
  let height = Infinity;
  for (const part of assembly.components) {
    const p = part.positions;
    for (let i = 0; i < p.length; i += 3) height = Math.min(height, p[i] * axis.x + p[i + 1] * axis.y + p[i + 2] * axis.z);
  }
  return height;
}
