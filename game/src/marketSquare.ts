import type { BreakwaterDistrict } from './breakwaterDistrict';
import { laySidewalk } from './districtArchitecture';
import { getTerrainHeight } from './terrain';

const PALE_PAVING = 0xbab5a5;
const FURNITURE = 0x845945;
const ROAD_X = -122;
const ROAD_Z = -68;

export function buildMarketStreets(district: BreakwaterDistrict): void {
  const corners: { x: number; z: number; yaw: number }[] = [];
  for (const side of [-1, 1]) {
    const x = ROAD_X + side * 6.32;
    const z = ROAD_Z + side * 5.82;
    const travel = side === 1 ? 0 : Math.PI;
    laySidewalk(district, -96, -74.8, x, true, travel + Math.PI / 2);
    laySidewalk(district, -61.2, -30, x, true, travel + Math.PI / 2);
    laySidewalk(district, -149, -128.8, z, false, travel);
    laySidewalk(district, -115.2, -84, z, false, travel);
    for (const hand of [-1, 1]) {
      corners.push({ x: ROAD_X + side * 6.31, z: ROAD_Z + hand * 5.80,
        yaw: (side === hand ? Math.PI : 0) + (side < 0 ? Math.PI / 2 : 0) });
    }
    const roadZ = ROAD_Z + side * 6.15;
    const roadX = ROAD_X + side * 6.55;
    district.scenic('cityCrosswalk', [2.6, .006, 10], ROAD_X, roadZ, Math.PI / 2,
      getTerrainHeight(ROAD_X, roadZ) + .026);
    district.scenic('cityCrosswalk', [2.6, .006, 9], roadX, ROAD_Z, 0,
      getTerrainHeight(roadX, ROAD_Z) + .026);
  }
  district.sidewalks('cityWalkCorner', [2.74, .16, 2.74], corners);
  for (const [x, z, w, d] of [[-109.3, -44.8, 14.7, 5.9], [-137.4, -42, 15, 6.8],
    [-138.6, -32.5, 16.4, 10.7], [-107.5, -75.6, 11, 2.2], [-137, -74.9, 13.7, 2.2]]) {
    district.solidBox([w, .13, d], x, getTerrainHeight(x, z) + .025, z, PALE_PAVING);
  }
  for (const [x, z] of [[-126.5, -47], [-122.9, -68.5], [-106.3, -67.2]]) {
    district.scenic('cityManhole', [.67, .024, .67], x, z, x,
      getTerrainHeight(x, z) + .012);
  }
}

export function furnishMarketStreets(district: BreakwaterDistrict): void {
  const treePits = [[-144.4, -34, 6.9], [-132.8, -33.8, 5.3], [-143.4, -29.1, 6.3],
    [-110, -42.8, 5.8], [-101.4, -44.1, 5.3], [-117.35, -56.7, 5.4], [-129.9, -72.8, 4.8]];
  for (const [x, z, height] of treePits) {
    const ground = getTerrainHeight(x, z) + .1;
    district.part('Market tree planter', [2.05, .43, 2.05], x, ground + .215, z, 0xa69a82,
      'concrete', true, undefined, 'cityTreePit');
    district.part('Market street tree', [height * .68, height, height * .71], x, ground + .41 + height / 2, z,
      0x507451, 'wood', true, undefined, 'tree', x * .29);
  }
  for (const side of [-1, 1]) for (const end of [-1, 1]) {
    const x = ROAD_X + side * 5.82;
    const z = ROAD_Z + end * 5.17;
    district.part('Corner bollard', [.25, .91, .26], x, getTerrainHeight(x, z) + .48, z, 0x38515a,
      'metal', true, undefined, 'cityBollard');
  }
  for (const [x, z, yaw] of [[-107, -44.6, .06], [-103.8, -45.4, -.15], [-110.3, -45.8, .18]]) {
    const y = getTerrainHeight(x, z) + .13;
    district.part('Arcade café table', [1.06, .69, .92], x, y + .36, z, FURNITURE, 'wood', false, undefined, 'coffeeTable', yaw);
    for (const side of [-1, 1]) {
      district.part('Arcade café chair', [.55, .91, .54], x + side * .84, y + .47, z + side * .19,
        FURNITURE, 'wood', false, undefined, 'chair', side * (Math.PI / 2 + yaw));
    }
  }
  for (const [x, z, yaw] of [[-140.2, -32.7, .25], [-136.4, -29.4, Math.PI], [-134, -36.6, -.2]]) {
    district.part('Square bench', [2.18, .90, .64], x, getTerrainHeight(x, z) + .56, z,
      FURNITURE, 'wood', false, undefined, 'bench', yaw);
  }
}
