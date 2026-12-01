import { DISTRICT_BOUNDS, LEGACY_VALLEY } from './districtLayout';

export type MapPoint = readonly [x: number, z: number];
type GradePoint = readonly [x: number, z: number, elevation: number];

export const VALLEY = {
  size: 400, halfSize: 200, chunkSize: 50, waterLevel: 0.65, innerEdge: 194,
  spawn: [-85, 110] as MapPoint,
  square: [0, 0] as MapPoint,
  lake: { center: [112, 95] as MapPoint, radii: [30, 34] as MapPoint },
  cave: { entrance: [-58, -124] as MapPoint, length: 23, floor: 12.4 },
  falls: { center: [60, -151] as MapPoint, topZ: -160, footZ: -140 },
};

export const WORLD_BOUNDS = LEGACY_VALLEY ? VALLEY : DISTRICT_BOUNDS;

export const REGIONS = {
  meadow: { name: 'Suncrest Meadow', center: VALLEY.spawn, size: [35, 30] },
  village: { name: 'Windmere Village', center: [0, -2], size: [45, 44] },
  westFields: { name: 'West Fields', center: [-73, 38], size: [35, 24] },
  farm: { name: 'South Farm', center: [0, 106], size: [43, 27] },
  ruins: { name: 'Ancient Ruins', center: [-115, -60], size: [32, 27] },
  woods: { name: 'Whisperwood', center: [-105, -135], size: [47, 33] },
  ridge: { name: 'North Ridge', center: [-25, -145], size: [45, 36] },
  falls: { name: 'Silverbrook Falls', center: VALLEY.falls.center, size: [20, 26] },
  quarry: { name: 'The Quarry', center: [142, -113], size: [35, 31] },
  field: { name: 'Spell Field', center: [92, -72], size: [26, 29] },
  crossing: { name: 'Silverbrook Crossing', center: [68, 12], size: [18, 14] },
  mill: { name: 'Millstead', center: [145, 45], size: [24, 19] },
  lake: { name: 'Lake Silverbrook', center: VALLEY.lake.center, size: [37, 39] },
  south: { name: 'South Fields', center: [65, 150], size: [49, 26] },
} as const satisfies Record<string, { name: string; center: MapPoint; size: MapPoint }>;
export type RegionId = keyof typeof REGIONS;

export function regionAt(x: number, z: number): RegionId | null {
  let closest: RegionId | null = null;
  let best = 1;
  for (const [id, region] of Object.entries(REGIONS)) {
    const dist = Math.hypot((x - region.center[0]) / region.size[0], (z - region.center[1]) / region.size[1]);
    if (dist >= best) continue;
    closest = id as RegionId;
    best = dist;
  }
  return closest;
}

function route(id: string, width: number, points: readonly GradePoint[], kind: 'road' | 'trail' = 'road') {
  return { id, width, points, kind };
}

export const ROUTES = [
  route('meadow', 5.6, [[...VALLEY.spawn,13.5],[-71,89,11],[-50,60,6.9],[-31,35,3.5],[-14,15,2.6],[0,0,2.6]]),
  route('ruins', 5.2, [[0,0,2.6],[-20,-5,2.6],[-42,-7,2.6],[-73,-27,3.4],[-94,-46,4.2],[-115,-60,4.4],[-126,-86,5.8],[-119,-109,7.4],[-106,-122,8.9],[-105,-135,9.6]]),
  route('west', 3.2, [[-115,-60,4.4],[-137,-46,5],[-147,-15,5.5],[-140,28,6.2],[-119,55,7.3],[-104,77,9.1],[...VALLEY.spawn,13.5]], 'trail'),
  route('ridge', 2.8, [[-105,-135,9.6],[-88,-143,12],[-75,-155,18],[-57,-157,24],[-32,-151,31],[-25,-145,33],[-17,-132,30],[-34,-118,23],[-11,-116,17],[4,-103,10],[14,-65,3.2],[4,-37,2.6],[0,0,2.6]], 'trail'),
  route('cave', 2.6, [[-105,-135,9.6],[-83,-124,10],[-68,-121,11.5],[...VALLEY.cave.entrance,VALLEY.cave.floor]], 'trail'),
  route('east', 5.8, [[0,0,2.6],[29,4,2.6],[47,9,2.3],[56,12,2.15],[...REGIONS.crossing.center,2.15],[80,12,2.15],[90,13,2.8],[114,22,3.2],[...REGIONS.mill.center,3.4]]),
  route('quarry', 4.6, [[90,13,2.8],[101,-18,4.4],[100,-47,4],[...REGIONS.field.center,3],[117,-87,4.1],[130,-100,4],[...REGIONS.quarry.center,3.5],[147,-130,7.7],[155,-137,12]]),
  route('north-crossing', 4, [[14,-65,3.2],[34,-69,2.5],[49,-69,2.15],[61,-69,2.15],[73,-69,2.15],[79,-68,2.5],[...REGIONS.field.center,3]]),
  route('south', 5.2, [[...REGIONS.mill.center,3.4],[151,62,3.5],[157,101,3.2],[159,126,2.9],[155,143,2.15],[145,143,2.15],[134,143,2.15],[113,151,2.9],[70,147,4.4],[36,131,4.3],[...REGIONS.farm.center,3.7],[-35,108,5],[-61,110,9.2],[...VALLEY.spawn,13.5]]),
  route('shore', 2.8, [[47,9,2.3],[46,35,2.8],[57,62,3],[68,82,2.9],[77,106,2.6],[88,125,3],[113,151,2.9]], 'trail'),
  route('market-lane', 4.1, [[-34,6,2.6],[-15,4,2.6],[0,0,2.6],[8,-13,2.6],[5,-25,2.6],[4,-37,2.6],[-1,-44,2.6],[-9,-42,2.6],[-24,-42,2.6],[-39,-32,2.6],[-42,-7,2.6]]),
  route('mill-lane', 2.8, [[...REGIONS.mill.center,3.4],[132,56,3.4],[128.6,61.8,2.8]], 'trail'),
  route('south-ford', 2.8, [[131,144,2.2],[139,153,1.55],[149,153,.78],[158,153,1.7],[155,143,2.15]], 'trail'),
];

export const RIVER_PATH: readonly MapPoint[] = [
  [60,-146],[68,-105],[61,-69],[58,-35],REGIONS.crossing.center,[65,38],[83,65],
  VALLEY.lake.center,[130,119],[145,143],[158,185],[161,200],
];

export const BRIDGES = [
  { id: 'crossing', center: REGIONS.crossing.center, width: 4.5 },
  { id: 'north-crossing', center: [61, -69], width: 4 },
  { id: 'south', center: [145, 143], width: 4.5 },
] as const;

type BuildingStyle = 'hero' | 'bakery' | 'inn' | 'tower' | 'smithy' | 'timber' | 'stone' | 'canopy' | 'hall' | 'gate';
function building(id: string, name: string, x: number, z: number, width: number, depth: number, yaw: number, style: BuildingStyle) {
  return { id, name, x, z, width, depth, yaw, style, radius: Math.max(width, depth) * .68 + 1.4 };
}

export const BUILDINGS = [
  building('hearth', 'The Golden Hearth', -18, -18, 11, 10, .38, 'inn'),
  building('bakery', 'Bakery', 17, -11, 8, 8, -1.15, 'bakery'),
  building('smithy', 'Smithy', 20, 15, 8, 8, Math.PI, 'smithy'),
  building('watch', 'Watchtower', 14, -31, 8, 8, 0, 'tower'),
  building('garden', 'Garden Cottage', -20, 23, 8, 9, 1.68, 'hero'),
  building('weaver', 'Weaver’s Cottage', -32, -15, 7, 7, .22, 'timber'),
  building('alder', 'Alder House', 28, -24, 7, 8, -1.2, 'stone'),
  building('market', 'Market Hall', 2, 12, 10, 4.8, Math.PI, 'canopy'),
  building('carpenter', 'Carpenter', -36, 17, 8, 7, 1.52, 'timber'),
  building('store', 'Storehouse', 38, -4, 8, 7, .35, 'stone'),
  building('gate', 'North Gate', -9, -42, 8, 4.5, Math.PI / 2, 'gate'),
  building('hall', 'Meeting Hall', -31, -31, 8, 10, .28, 'hall'),
  building('mill', 'Silverbrook Mill', 128, 64, 8, 7, -1.2, 'stone'),
  building('fisher', 'Fisher’s Shed', 145, 54, 7, 6, 1.4, 'timber'),
  building('farm', 'South Farmhouse', 1, 119, 8, 7, Math.PI, 'timber'),
  building('barn', 'West Barn', -68, 26, 9, 7, .2, 'canopy'),
  building('forester', 'Forester’s Hut', -113, -122, 6, 6, 1.5, 'timber'),
  building('quarry', 'Stonecutters’ Shed', 149, -103, 7, 5, -.85, 'canopy'),
];
export type BuildingPlacement = typeof BUILDINGS[number];

export const FIELD_PLOTS = [
  { center: [-78, 43] as MapPoint, size: [30, 18] as MapPoint, kind: 'orchard' },
  { center: [14, 110] as MapPoint, size: [22, 16] as MapPoint, kind: 'grain' },
  { center: [-13, 93] as MapPoint, size: [28, 15] as MapPoint, kind: 'grain' },
  { center: [149, 90] as MapPoint, size: [10, 24] as MapPoint, kind: 'orchard' },
] as const;

export const ACTOR_SOCKETS = [
  { id: 'market.gather', region: 'village', role: 'gather', center: [-7, 2], radius: 3, count: 6, yaw: 0 },
  { id: 'grain.graze', region: 'farm', role: 'wildlife', center: [29, 114], radius: 4, count: 4, yaw: 0 },
  { id: 'woods.glade', region: 'woods', role: 'wildlife', center: [-127, -140], radius: 4, count: 3, yaw: 0 },
  { id: 'quarry.stockyard', region: 'quarry', role: 'encounter', center: [139, -108], radius: 5, count: 4, yaw: 0 },
  { id: 'ruins.courtyard', region: 'ruins', role: 'encounter', center: [-105, -66], radius: 4, count: 3, yaw: 0 },
] as const;

export const BUILDING_LINKS = BUILDINGS.map((b) => ({
  id: `${b.id}.entry`, kind: 'doorway' as const, placementId: b.id,
  from: [b.x + Math.sin(b.yaw) * (b.depth / 2 + 2), b.z + Math.cos(b.yaw) * (b.depth / 2 + 2)] as MapPoint,
  to: [b.x, b.z] as MapPoint,
  width: b.style === 'gate' ? 3.6 : b.style === 'tower' ? 1.4 : 1.8,
}));

export const SPECIAL_LINKS = [
  { id: 'hearth.stairs', kind: 'stairs', supportId: 'inn_upper', alternate: 'hearth.balcony', width: 1.55 },
  { id: 'watch.stairs', kind: 'stairs', supportId: 'wt_shaft', width: 1.4 },
  { id: 'ridge.cave', kind: 'cave', width: 3.2, from: VALLEY.cave.entrance, to: [-58, -145] as MapPoint },
  ...BRIDGES.map((b) => ({ id: b.id, kind: 'bridge' as const, width: b.width, center: b.center, alternate: b.id === 'crossing' ? 'north-crossing' : 'crossing' })),
];
