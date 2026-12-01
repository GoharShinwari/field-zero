import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { CONFIG, ImpactMaterial, PropMaterialKind } from './config';

export interface ImpactContact {
  source: 'flight' | 'landing' | 'debris' | 'speed' | 'telekinesis' | 'earth' | 'air' | 'water' | 'explosion' |
    'spatial-blue' | 'spatial-red' | 'spatial-purple';
  collider: RAPIER.Collider;
  position: THREE.Vector3;
  normal: THREE.Vector3;
  velocity: THREE.Vector3;
  sourceMass: number;
  radius: number;
  fresh: boolean;
  allowFracture?: boolean;
  destructionScale?: number;
  suppressPush?: boolean;
  center?: THREE.Vector3;
  capsuleHalfHeight?: number;
  targetVelocity?: THREE.Vector3;
  generation?: number;
}

export type ImpactOutcome = 'contact' | 'push' | 'damage' | 'fracture';

export interface ImpactResult {
  outcome: ImpactOutcome;
  kind: PropMaterialKind;
  speed: number;
  strength: number;
  remainingSpeed: number;
  through: boolean;
}

export interface ImpactCue {
  source: ImpactContact['source'];
  outcome: ImpactOutcome;
  kind: PropMaterialKind;
  material?: ImpactMaterial;
  position: THREE.Vector3;
  normal: THREE.Vector3;
  direction: THREE.Vector3;
  strength: number;
  collapsePositions: THREE.Vector3[];
}

export function velocityAtPoint(body: RAPIER.RigidBody | null, point: THREE.Vector3): THREE.Vector3 {
  if (!body || body.isFixed()) return new THREE.Vector3();
  return new THREE.Vector3().copy(body.angvel())
    .cross(new THREE.Vector3().copy(point).sub(body.worldCom())).add(body.linvel());
}

export function measureImpactThickness(contact: ImpactContact, boundsRadius: number): number {
  const inward = contact.normal.clone().negate();
  const range = Math.max(0.10, boundsRadius * 2 + 0.2);
  const origin = contact.position.clone().addScaledVector(inward, 0.014);
  const exit = contact.collider.castRay(new RAPIER.Ray(origin, inward), range, false);
  return exit >= 0 ? Math.max(0.06, 0.014 + exit) : Math.max(0.06, boundsRadius * 0.78);
}

export function impactResistance(
  material: ImpactMaterial, thickness: number, volume: number, fixed: boolean, anchorFactor: number
): number {
  const faceArea = THREE.MathUtils.clamp(volume / Math.max(thickness, 0.14), 0.26, 2.65);
  const span = Math.sqrt(faceArea);
  const depth = 0.45 + Math.min(5.6, thickness) * (fixed ? 1 : 1.22);
  return CONFIG.impact.resistance[material] * depth * span * (fixed ? anchorFactor : 0.135);
}
