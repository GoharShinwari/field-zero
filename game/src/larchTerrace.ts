import type { BreakwaterDistrict } from './breakwaterDistrict';
import { laySidewalk } from './districtArchitecture';
import { getTerrainHeight } from './terrain';

const ROAD_X = -122;
const ROAD_Z = 53;
const STONE = 0xb8aa93;

export function buildLarchStreets(district: BreakwaterDistrict): void {
  const corners: { x: number; z: number; yaw: number }[] = [];
  for (const side of [-1, 1]) {
    const x = ROAD_X + side * 5.32;
    const z = ROAD_Z + side * 5.32;
    const yaw = side < 0 ? Math.PI : 0;
    laySidewalk(district, 28, 46.33, x, true, yaw + Math.PI / 2);
    laySidewalk(district, 59.67, 103, x, true, yaw + Math.PI / 2);
    laySidewalk(district, -153, -128.65, z, false, yaw);
    laySidewalk(district, -115.35, -99, z, false, yaw);
    for (const end of [-1, 1]) {
      corners.push({ x, z: ROAD_Z + end * 5.32,
        yaw: (side === end ? Math.PI : 0) + (side < 0 ? Math.PI / 2 : 0) });
    }
    const stripeX = ROAD_X + side * 5.9;
    const stripeZ = ROAD_Z + side * 5.9;
    district.scenic('cityCrosswalk', [2.4, .006, 8.2], ROAD_X, stripeZ, Math.PI / 2,
      getTerrainHeight(ROAD_X, stripeZ) + .025);
    district.scenic('cityCrosswalk', [2.4, .006, 8.2], stripeX, ROAD_Z, 0,
      getTerrainHeight(stripeX, ROAD_Z) + .025);
  }
  district.sidewalks('cityWalkCorner', [2.67, .16, 2.67], corners);

  // Shared garden access runs from the west sidewalk to the apartment stoop.
  for (const [x, z, w, d] of [[-134.75, 79, 14.2, 2.4], [-140.75, 75.5, 2.25, 7.3],
    [-109.5, 74.3, 12.2, 1.9], [-115.55, 67.8, 1.9, 13.6],
    [-110.5, 44.65, 2.3, 4.2], [-146, 45, 2.3, 3.3]]) {
    district.solidBox([w, .11, d], x, getTerrainHeight(x, z) + .045, z, STONE);
  }
}

export function furnishLarchGarden(district: BreakwaterDistrict): void {
  for (const [x, z, yaw] of [[-138.2, 77.5, Math.PI], [-135.2, 81.1, 0], [-143.2, 78.6, Math.PI / 2]]) {
    district.part('Larch garden bench', [1.8, .9, .65], x, getTerrainHeight(x, z) + .48, z,
      0x8d633f, 'wood', false, undefined, 'bench', yaw);
  }
  for (const [x, z, h] of [[-143.5, 82, 5.7], [-131.65, 82.3, 4.8], [-150.5, 45.5, 4.9], [-104.8, 45.35, 4.5]]) {
    district.part('Larch garden tree', [h * .7, h, h * .73], x, getTerrainHeight(x, z) + h / 2, z,
      0x587351, 'wood', true, undefined, 'tree', x * .29);
  }
  for (const [x, z, yaw] of [[-145.8, 81.3, .16], [-142.5, 83.3, -.3], [-137.8, 82.9, .35], [-134.4, 83.6, -.5]]) {
    district.scenic('shrub', [2.1, .87, 1.28], x, z, yaw);
  }
}
