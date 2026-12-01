import * as THREE from 'three';
import type { DistrictAsset } from './assetLoader';
import type { BreakwaterDistrict } from './breakwaterDistrict';
import type { DistrictBuilding } from './districtLayout';

const architecture = {
  market: { wall: 'cityBrick', ground: 'cityShopWall', window: 'cityBrickPaired', street: 'cityShopWindow', trim: 'cityStoneCornice', door: 'cityShopDoor' },
  exchange: { wall: 'cityStone', ground: 'cityStone', window: 'cityStoneWindow', street: 'cityStoneWindow', trim: 'cityStoneCornice', door: 'cityLobbyDoor' },
  press: { wall: 'cityShopWall', ground: 'cityShopWall', window: 'cityMetalWindow', street: 'cityShopWindow', trim: 'cityMetalCornice', door: 'cityShopDoor' },
  union: { wall: 'cityBrick', ground: 'cityBrick', window: 'cityBrickArched', street: 'cityBrickArched', trim: 'cityBrickCornice', door: 'cityLobbyDoor' },
  larchBrick: { wall: 'cityBrick', ground: 'cityBrick', window: 'cityBrickArched', street: 'cityBrickPaired', trim: 'cityBrickCornice', door: 'cityLobbyDoor' },
  larchStone: { wall: 'cityStone', ground: 'cityStone', window: 'cityStoneWindow', street: 'cityStoneWindow', trim: 'cityStoneCornice', door: 'cityLobbyDoor' },
  freight: { wall: 'citySheetMetal', ground: 'citySheetMetal', window: 'cityClerestory', street: 'cityClerestory', trim: 'cityMetalCornice', door: 'citySheetMetal' },
  workshop: { wall: 'cityWorkshopWall', ground: 'cityWorkshopWall', window: 'cityClerestory', street: 'cityClerestory', trim: 'cityBrickCornice', door: 'citySheetMetal' },
  pilot: { wall: 'cityStone', ground: 'cityStone', window: 'cityStoneWindow', street: 'cityStoneWindow', trim: 'cityStoneCornice', door: 'cityServiceDoor' },
} as const satisfies Record<NonNullable<DistrictBuilding['facade']>,
  Record<'wall' | 'ground' | 'window' | 'street' | 'trim' | 'door', DistrictAsset>>;

export function facadeStyle(facade: DistrictBuilding['facade']) {
  return facade ? architecture[facade] : undefined;
}

export function buildWindowBays(district: BreakwaterDistrict, building: DistrictBuilding, level: number,
  length: number, height: number, x: number, y: number, z: number, yaw: number, support: string): boolean {
  const style = facadeStyle(building.facade);
  if (!style) return false;
  const model = level ? style.window : style.street;
  const nominal = model === 'cityShopWindow' || model === 'cityStoneWindow' ? 2.65 : 3.9;
  const count = Math.max(1, Math.round(length / nominal));
  const width = length / count;
  const sill = building.use === 'warehouse' ? 2.12 : 0;
  for (let bay = 0; bay < count; bay++) {
    const offset = (bay + .5) * width - length / 2;
    if (!district.windowBay(building.name, model, [width, height - sill, .32],
      new THREE.Vector3(x + offset * Math.cos(yaw), y + (height + sill) / 2, z - offset * Math.sin(yaw)), yaw, support)) return false;
  }
  if (sill) district.part(building.name + ' siding', [length, sill, .24], x, y + sill / 2, z,
    building.wall, 'metal', true, support, style.wall, yaw);
  return true;
}

export function laySidewalk(district: BreakwaterDistrict, from: number, to: number, axis: number,
  northSouth: boolean, yaw: number): void {
  const count = Math.ceil((to - from) / 3);
  const span = (to - from) / count;
  const tiles = Array.from({ length: count }, (_, i) => {
    const at = from + (i + .5) * span;
    return { x: northSouth ? axis : at, z: northSouth ? at : axis, yaw };
  });
  district.sidewalks('cityWalk', [span + .01, .16, 2.65], tiles);
}
