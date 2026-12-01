import * as THREE from 'three';
import type { BreakwaterDistrict } from './breakwaterDistrict';
import { laySidewalk } from './districtArchitecture';
import type { PhysicsRegistry } from './physics';
import { getTerrainHeight } from './terrain';

const ASPHALT = 0x777b78;
const QUAY = 0x9ba99e;
const STEEL = 0x466474;
const AMBER = 0xc98742;
const AXIS_Y = new THREE.Vector3(0, 1, 0);
const AXIS_X = new THREE.Vector3(1, 0, 0);

export function buildWorkingWaterfront(district: BreakwaterDistrict): void {
  for (const [x, z, w, d, color] of [
    [-28, -117.15, 18.2, 5.7, ASPHALT],
    [8.35, -116.15, 24.8, 5.05, ASPHALT],
    [18.35, -97.9, 10.5, 8.5, ASPHALT],
    [66.3, -97.5, 10.8, 3.0, QUAY],
    [75.85, -99, 4.6, 2.5, QUAY],
    [76.95, -108.1, 2.5, 16.4, QUAY],
    [71.35, -112.9, 6.55, 4.4, QUAY],
  ]) {
    district.solidBox([w, .12, d], x, getTerrainHeight(x, z) + .03, z, color);
  }

  laySidewalk(district, -37, -11.4, -103, false, Math.PI);
  laySidewalk(district, .8, 19.3, -103, false, Math.PI);
  laySidewalk(district, -37, -11.4, -114.85, false, 0);
  laySidewalk(district, .8, 19.3, -114.85, false, 0);
  laySidewalk(district, 59.8, 80, -85.75, false, Math.PI);
  laySidewalk(district, 59.8, 80, -96.3, false, 0);
  for (const [x, z, length] of [[-11.9, -109, 10.3], [.9, -109, 10.3], [71.3, -91, 8.4]]) {
    district.scenic('cityCrosswalk', [2.5, .006, length], x, z, 0, getTerrainHeight(x, z) + .026);
  }
}

export function furnishWorkingWaterfront(district: BreakwaterDistrict, physics: PhysicsRegistry): void {
  freightGantry(district, physics);
  const pier = 2.31;
  for (const [x, z, ground] of [
    [62.15, -98.45, getTerrainHeight(62.15, -98.45)],
    [69.7, -98.45, getTerrainHeight(69.7, -98.45)],
    [77.6, -111.25, pier], [82.4, -111.25, pier], [87.6, -111.25, pier],
    [77.6, -114.75, pier], [82.4, -114.75, pier], [87.6, -114.75, pier],
  ]) {
    district.part('Quay bollard', [.40, .64, .40], x, ground + .32, z, STEEL,
      'metal', true, undefined, 'cityBollard');
  }
  for (const [x, z, yaw, floor] of [
    [62.6, -86.15, Math.PI, getTerrainHeight(62.6, -86.15) + .096],
    [72, -86.15, Math.PI, getTerrainHeight(72, -86.15) + .096],
    [84.75, -111.35, Math.PI, pier],
  ]) {
    district.part('Basin bench', [1.85, .89, .64], x, floor + .46, z, 0x8a6b54,
      'wood', false, undefined, 'bench', yaw);
  }
  for (const [x, z, h] of [[62.3, -84.15, 4.8], [74.9, -84.15, 5.2], [77.8, -95.75, 4.4]]) {
    const ground = getTerrainHeight(x, z);
    district.part('Basin planter', [1.65, .42, 1.65], x, ground + .22, z, QUAY, 'concrete', true, undefined, 'cityTreePit');
    district.part('Basin tree', [h * .67, h, h * .69], x, ground + .43 + h / 2, z,
      0x4f7951, 'wood', true, undefined, 'tree', x * .15);
  }
}

function freightGantry(district: BreakwaterDistrict, physics: PhysicsRegistry): void {
  const centerX = 14.1;
  const z = -113.8;
  const halfSpan = 5.4;
  const crossbeam = 'north-freight.gantry.beam';
  const upperHeight = getTerrainHeight(centerX, z) + 7.2;
  const legs: string[] = [];
  for (const side of [-1, 1]) {
    const x = centerX + side * halfSpan;
    const y = getTerrainHeight(x, z) + .11;
    const footing = 'north-freight.gantry.footing.' + side;
    const leg = 'north-freight.gantry.leg.' + side;
    physics.registerSupportNode(footing, true);
    physics.registerSupportNode(leg, false, [[footing]]);
    district.part('Freight gantry footing', [1.45, .35, 1.86], x, y + .175, z, QUAY, 'concrete', true, footing);
    const base = y + .35;
    const height = upperHeight - base;
    const pieces = [-1, 1].map((member) => ({
      size: [.29, height, .30] as const,
      offset: new THREE.Vector3(0, 0, member * .55),
    }));
    const rise = height / 4;
    const brace = new THREE.Quaternion().setFromAxisAngle(AXIS_X, Math.atan2(1.1, rise));
    district.compoundPart('Freight gantry leg', new THREE.Vector3(x, base + height / 2, z),
      [...pieces, ...Array.from({ length: 4 }, (_, i) => ({
        size: [.18, Math.hypot(rise, 1.1), .18] as const,
        offset: new THREE.Vector3(0, (i - 1.5) * rise, 0),
        rotation: i % 2 ? brace.clone().invert() : brace,
      }))], AMBER, 'metal', leg);
    legs.push(leg);
  }
  physics.registerSupportNode(crossbeam, false, [legs]);
  const height = .94;
  const panel = halfSpan / 2;
  const brace = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -Math.atan2(panel, height));
  const beam = [-1, 1].flatMap((chord) => [-1, 1].map((face) => ({
    size: [halfSpan * 2 + .32, .18, .19] as const,
    offset: new THREE.Vector3(0, chord * height / 2, face * .34),
  })));
  const web = [-1, 1].flatMap((face) => Array.from({ length: 4 }, (_, i) => ({
    size: [.13, Math.hypot(panel, height), .14] as const,
    offset: new THREE.Vector3((i - 1.5) * panel, 0, face * .34),
    rotation: i % 2 ? brace.clone().invert() : brace,
  })));
  district.compoundPart('Freight gantry truss', new THREE.Vector3(centerX, upperHeight + height / 2, z),
    [...beam, ...web], AMBER, 'metal', crossbeam);
  const hoist = 'north-freight.gantry.hoist';
  physics.registerSupportNode(hoist, false, [[crossbeam]]);
  const trolleyX = centerX - 1.5;
  district.part('Freight gantry trolley', [1.15, .41, 1.1], trolleyX, upperHeight - .28, z, STEEL, 'metal', true, hoist);
  district.compoundPart('Freight gantry lifting tackle', new THREE.Vector3(trolleyX, upperHeight - 1.05, z), [
    { size: [.10, 1.14, .10], offset: new THREE.Vector3(0, .10, 0) },
    { size: [.66, .14, .31], offset: new THREE.Vector3(0, -.52, 0) },
    { size: [.13, .25, .14], offset: new THREE.Vector3(-.24, -.67, 0), rotation: new THREE.Quaternion().setFromAxisAngle(AXIS_Y, .32) },
  ], STEEL, 'metal', hoist);
}
