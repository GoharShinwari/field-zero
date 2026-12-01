export const LEGACY_VALLEY = typeof location !== 'undefined' && new URLSearchParams(location.search).get('map') === 'windmere';
export const WORLD_NAME = LEGACY_VALLEY ? 'Windmere Valley' : 'Breakwater District';
export const DISTRICT_SPAWN = [-11, 28] as const;
export const DISTRICT_LOOK_AT = [0, 4.1, -17] as const;
export const DISTRICT_DOCK = 39;
export const DISTRICT_BOUNDS = { size: 500, halfSize: 250, innerEdge: 244 } as const;
export const MILL_POND = { x: -105, z: 165, rx: 23, rz: 18 } as const;

export const DISTRICT_LANDMARKS = {
  staging: { name: 'Test Yard', center: [0, 18] },
  warehouse: { name: 'Transfer Hall', center: [16, -18] },
  tower: { name: 'Load Tower', center: [-10, -19] },
  park: { name: 'Signal Park', center: [-38, -5] },
  harbor: { name: 'East Quay', center: [34, 12] },
  bridge: { name: 'Channel Bridge', center: [47, -35] },
  annex: { name: 'Pier Annex', center: [66, -22] },
  rail: { name: 'Freight Row', center: [14, 51] },
  downtown: { name: 'Market Square', center: [-123, -57], radius: 42 },
  residential: { name: 'Larch Terrace', center: [-111, 57], radius: 42 },
  industrial: { name: 'North Freight', center: [0, -119], radius: 38 },
  marina: { name: 'Pilot Basin', center: [68, -99], radius: 27 },
  woodland: { name: 'Beacon Wood', center: [-148, 137], radius: 38 },
  pond: { name: 'Mill Pond', center: [MILL_POND.x, MILL_POND.z], radius: 30 },
  quarry: { name: 'Slate Cut', center: [-185, -116], radius: 30 },
} as const;

export const DISTRICT_STREETS = [
  { x: 0, z: 5, w: 113, d: 10 },
  { x: -5, z: -6, w: 11, d: 132 },
  { x: 10, z: -35, w: 54, d: 8 },
  { x: 69, z: -35, w: 20, d: 8 },
  { x: 30, z: 8, w: 7, d: 117 },
  { x: -27, z: 44, w: 28, d: 8 },
  { x: -99, z: 5, w: 151, d: 10 },
  { x: -122, z: -33, w: 10, d: 160 },
  { x: -122, z: 76, w: 8, d: 60 },
  { x: -112, z: -68, w: 77, d: 9 },
  { x: -81, z: -32, w: 8, d: 77 },
  { x: -120, z: 53, w: 68, d: 8 },
  { x: -95, z: 41, w: 7, d: 72 },
  { x: -64, z: -109, w: 128, d: 10 },
  { x: -5, z: -90, w: 10, d: 59 },
  { x: 25, z: -103, w: 9, d: 57 },
  { x: 26, z: -91, w: 26, d: 8 },
  { x: 70, z: -91, w: 24, d: 8 },
  { x: 66, z: -68, w: 7, d: 56 },
  { x: -154, z: -109, w: 54, d: 7 },
] as const;

export const DISTRICT_TRAILS = [
  { x: -124, z: 114, w: 3.5, d: 33 },
  { x: -146, z: 129, w: 47, d: 3.5 },
  { x: -168, z: 145, w: 3.5, d: 34 },
  { x: -116, z: 142, w: 28, d: 3 },
] as const;

export const DISTRICT_GRADES = [
  { x: -122, z: -47, w: 86, d: 76, y: 3.4 },
  { x: -116, z: 53, w: 75, d: 82, y: 3.8 },
  { x: -5, z: -114, w: 73, d: 49, y: 3.0 },
  { x: 66, z: -96, w: 15, d: 32, y: 2.2 },
  { x: 71, z: -112, w: 11.3, d: 7, y: 2.2 },
] as const;

export const DISTRICT_POPULATION = [
  { x: -17, z: 26, role: 'civilian' },
  { x: -39.6, z: -3.95, role: 'civilian' },
  { x: 35, z: 10.5, role: 'worker' },
  { x: -124, z: -54, role: 'civilian' },
  { x: -112, z: -43, role: 'civilian' },
  { x: -91, z: -62, role: 'civilian' },
  { x: -116, z: 48, role: 'civilian' },
  { x: -103, z: 59, role: 'civilian' },
  { x: -23, z: -113, role: 'worker' },
  { x: 14, z: -106, role: 'worker' },
  { x: 62, z: -94, role: 'worker' },
  { x: -149, z: 126, role: 'civilian' },
] as const;

export const DISTRICT_ARRIVALS: Partial<Record<keyof typeof DISTRICT_LANDMARKS, readonly [number, number, number]>> = {
  staging: [-11, 28, -.24],
  park: [-40.6, -4.9, 0],
  harbor: [34.15, 12.8, -Math.PI / 2],
  downtown: [-108, -39, 0],
  residential: [-107, 76, 0],
  industrial: [-4, -103, -.34],
  marina: [65, -96, -.61],
  woodland: [-153, 132, 1.35],
  pond: [-109, 145, Math.PI],
  quarry: [-175, -101, .36],
};

export function inDistrictStreet(x: number, z: number, margin = 0): boolean {
  return DISTRICT_STREETS.some(({ x: cx, z: cz, w, d }) =>
    Math.abs(x - cx) < w / 2 + margin && Math.abs(z - cz) < d / 2 + margin);
}

export function districtLandmark(x: number, z: number): string {
  let best = Infinity;
  let label: string = WORLD_NAME;
  for (const landmark of Object.values(DISTRICT_LANDMARKS)) {
    const { name, center } = landmark;
    const distance = Math.hypot(x - center[0], z - center[1]) / ('radius' in landmark ? landmark.radius : 22);
    if (distance >= 1 || distance >= best) continue;
    label = name;
    best = distance;
  }
  return label;
}

export interface DistrictBuilding {
  id: string;
  name: string;
  x: number;
  z: number;
  width: number;
  depth: number;
  stories: number;
  wall: number;
  use: 'shop' | 'office' | 'home' | 'warehouse' | 'pilot';
  facade?: 'market' | 'exchange' | 'press' | 'union' | 'larchBrick' | 'larchStone' | 'freight' | 'workshop' | 'pilot';
}

export const EXPANSION_BUILDINGS: readonly DistrictBuilding[] = [
  { id: 'market', name: 'Market Arcade', x: -108, z: -54, width: 15, depth: 12, stories: 2, wall: 0xad765a, use: 'shop', facade: 'market' },
  { id: 'exchange', name: 'Exchange Building', x: -139, z: -52, width: 17, depth: 13, stories: 4, wall: 0x9a9f97, use: 'office', facade: 'exchange' },
  { id: 'press', name: 'Harbor Press', x: -106, z: -81, width: 14, depth: 11, stories: 3, wall: 0x6f8784, use: 'office', facade: 'press' },
  { id: 'union', name: 'Union Hall', x: -137, z: -82, width: 16, depth: 12, stories: 3, wall: 0xbba176, use: 'office', facade: 'union' },
  { id: 'larch-8', name: '8 Larch Terrace', x: -107, z: 66, width: 10, depth: 9, stories: 2, wall: 0xab866f, use: 'home', facade: 'larchBrick' },
  { id: 'larch-11', name: '11 Larch Terrace', x: -138, z: 67, width: 11, depth: 9, stories: 3, wall: 0x809991, use: 'home', facade: 'larchStone' },
  { id: 'larch-14', name: '14 Larch Terrace', x: -108, z: 38, width: 10, depth: 9, stories: 2, wall: 0xb9a187, use: 'home', facade: 'larchStone' },
  { id: 'larch-17', name: '17 Larch Terrace', x: -143, z: 38, width: 12, depth: 10, stories: 2, wall: 0xa4755d, use: 'home', facade: 'larchBrick' },
  { id: 'freight', name: 'North Freight Shed', x: 6, z: -126, width: 23, depth: 15, stories: 1, wall: 0x68898b, use: 'warehouse', facade: 'freight' },
  { id: 'machine', name: 'Machine Shop', x: -28, z: -126, width: 16, depth: 12, stories: 1, wall: 0x9c7250, use: 'warehouse', facade: 'workshop' },
  { id: 'pilot', name: 'Pilot Station', x: 72, z: -104, width: 8, depth: 8, stories: 1, wall: 0xe1c590, use: 'pilot', facade: 'pilot' },
];
