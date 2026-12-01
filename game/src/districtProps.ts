import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import type { DistrictAsset, DistrictAssets } from './assetLoader';
import { CONFIG, PropMaterialKind } from './config';
import { prepareVisualAssemblyFromObject } from './meshSlicer';

export type Dimensions = readonly [width: number, height: number, depth: number];

export const DISTRICT_PROPS = {
  sedan: { name: 'Sedan', group: 'Vehicles', kind: 'metal', size: [1.85, 1.5, 4.2] },
  hatchback: { name: 'Hatchback', group: 'Vehicles', kind: 'metal', size: [1.77, 1.46, 3.84] },
  delivery: { name: 'Delivery truck', group: 'Vehicles', kind: 'metal', size: [2.45, 2.9, 5.6] },
  loader: { name: 'Wheel loader', group: 'Vehicles', kind: 'metal', size: [2.6, 3.1, 5.4] },
  van: { name: 'Van', group: 'Vehicles', kind: 'metal', size: [2.2, 2.3, 4.6] },
  container: { name: 'Freight container', group: 'Industry', kind: 'metal', size: [2.6, 2.65, 6.1] },
  tire: { name: 'Loose tire', group: 'Industry', kind: 'wood', size: [.65, .65, .24] },
  barrier: { name: 'Barricade', group: 'Industry', kind: 'wood', size: [1.55, 1.13, .68] },
  sofa: { name: 'Sofa', group: 'Furniture', kind: 'wood', size: [1.9, .88, .85] },
  coffeeTable: { name: 'Coffee table', group: 'Furniture', kind: 'wood', size: [1.24, .48, .63] },
  bookcase: { name: 'Bookcase', group: 'Furniture', kind: 'wood', size: [1.32, 1, .37] },
  trashcan: { name: 'Waste bin', group: 'Street', kind: 'metal', size: [.45, .65, .45] },
  houseplant: { name: 'Potted plant', group: 'Street', kind: 'wood', size: [.4, .65, .4] },
  planter: { name: 'Garden planter', group: 'Street', kind: 'wood', size: [1.24, 1, .66] },
  cone: { name: 'Traffic cone', group: 'Street', kind: 'wood', size: [.44, .64, .44] },
} as const satisfies Partial<Record<DistrictAsset, { name: string; group: string; kind: PropMaterialKind; size: Dimensions }>>;

type Vehicle = { mass: number; cab: number; length: number; rear?: boolean };
const vehicles: Partial<Record<DistrictAsset, Vehicle>> = {
  sedan: { mass: 32, cab: .37, length: .53 },
  hatchback: { mass: 25, cab: .42, length: .58 },
  van: { mass: 49, cab: .49, length: .84 },
  flatbed: { mass: 63, cab: .46, length: .28 },
  delivery: { mass: 75, cab: .56, length: .66, rear: true },
  loader: { mass: 104, cab: .50, length: .42 },
};

export function fitDistrictModel(assets: DistrictAssets, id: DistrictAsset, size: Dimensions): THREE.Group {
  const model = assets[id].clone(true);
  const bounds = new THREE.Box3().setFromObject(model);
  const center = bounds.getCenter(new THREE.Vector3());
  const span = bounds.getSize(new THREE.Vector3());
  const wrapper = new THREE.Group();
  const fit = new THREE.Group();
  model.position.sub(center);
  fit.add(model);
  fit.scale.set(size[0] / Math.max(.01, span.x), size[1] / Math.max(.01, span.y), size[2] / Math.max(.01, span.z));
  wrapper.add(fit);
  return wrapper;
}

export function districtPropAssembly(assets: DistrictAssets, key: keyof typeof DISTRICT_PROPS, scale: number) {
  const { size, kind } = DISTRICT_PROPS[key];
  const scaled = [size[0] * scale, size[1] * scale, size[2] * scale] as const;
  return prepareVisualAssemblyFromObject(fitDistrictModel(assets, key, scaled), kind).assembly;
}

export function districtColliders(size: Dimensions, kind: PropMaterialKind, model?: DistrictAsset, glass = false, massScale = 1) {
  const [w, h, d] = size;
  const profile = model ? vehicles[model] : undefined;
  const props = CONFIG.materials[kind];
  const box = (sx: number, sy: number, sz: number, x = 0, y = 0, z = 0) =>
    RAPIER.ColliderDesc.cuboid(sx / 2, sy / 2, sz / 2).setTranslation(x, y, z)
      .setDensity(glass ? 1.25 : props.density).setFriction(props.friction).setRestitution(props.restitution)
      .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS);
  if (profile) {
    const chassis = [w, h * (1 - profile.cab) * .74, d] as const;
    const cab = [w * .85, h * profile.cab, d * profile.length] as const;
    const wheel = [w * .20, h * .40, Math.min(d * .18, h * .51)] as const;
    const density = profile.mass * massScale / (chassis[0] * chassis[1] * chassis[2] +
      cab[0] * cab[1] * cab[2] + 4 * wheel[0] * wheel[1] * wheel[2]);
    return [
      box(...chassis, 0, h * (.5 - profile.cab) - chassis[1] / 2).setDensity(density),
      box(...cab, 0, (h - cab[1]) / 2, profile.rear ? d * .13 : 0).setDensity(density),
      ...[-1, 1].flatMap((side) => [-1, 1].map((axle) => box(...wheel, side * w * .39,
        (wheel[1] - h) / 2, axle * d * .32).setFriction(.94).setRestitution(.02).setDensity(density))),
    ];
  }
  if (model === 'tree') {
    const trunk = RAPIER.ColliderDesc.cylinder(h * .31, w * .057).setTranslation(0, -h * .19, 0)
      .setDensity(.70).setFriction(.7).setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS);
    const crown = RAPIER.ColliderDesc.ball(Math.min(w * .36, h * .34)).setTranslation(0, h * .17, 0)
      .setDensity(.12).setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS);
    return [trunk, crown];
  }
  const collider = box(w, h, d);
  if (model === 'cone' || model === 'houseplant') collider.setDensity(.37);
  if (model === 'tire') collider.setFriction(1.05).setRestitution(.31);
  if (model === 'container') collider.setDensity(.65);
  return [collider];
}
