import { DISTRICT_DOCK, DISTRICT_GRADES, DISTRICT_TRAILS, EXPANSION_BUILDINGS, LEGACY_VALLEY, MILL_POND, inDistrictStreet } from './districtLayout';
import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { CONFIG } from './config';
import { EnvironmentState } from './environment';
import { QualityPreset } from './config';
import { ValleyWater } from './valleyWater';
import { PhysicsRegistry } from './physics';
import { BUILDINGS, FIELD_PLOTS, REGIONS, RIVER_PATH, ROUTES, VALLEY, WORLD_BOUNDS, MapPoint, regionAt } from './worldLayout';

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function hash2(x: number, z: number): number {
  const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function valueNoise2D(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

function fbm(x: number, z: number): number {
  return (
    valueNoise2D(x, z) * 0.58 +
    valueNoise2D(x * 2.1 + 11.3, z * 2.1 - 7.1) * 0.28 +
    valueNoise2D(x * 4.3 - 3.7, z * 4.3 + 19.4) * 0.14
  );
}

function ridgedFbm(x: number, z: number): number {
  const n1 = 1 - Math.abs(valueNoise2D(x, z) * 2 - 1);
  const n2 = 1 - Math.abs(valueNoise2D(x * 2.2 + 5.7, z * 2.2 - 3.1) * 2 - 1);
  const n3 = 1 - Math.abs(valueNoise2D(x * 4.6 - 8.2, z * 4.6 + 6.4) * 2 - 1);
  return Math.pow(n1 * 0.62 + n2 * 0.28 + n3 * 0.1, 1.35);
}

const { halfSize, size } = WORLD_BOUNDS;
const { chunkSize, waterLevel, lake, cave } = VALLEY;
const subdivisions = 40;
const step = chunkSize / subdivisions;
const divisions = size / step;
const stride = divisions + 1;

function segments(points: readonly (MapPoint | readonly [number, number, number])[], soft = false) {
  const knots = points.map(([x, z, y]) => new THREE.Vector3(x, y ?? 0, z));
  const sampled = soft ? new THREE.CatmullRomCurve3(knots).getPoints((points.length - 1) * 5) : knots;
  return sampled.slice(1).map((b, i) => {
    const a = sampled[i];
    const dx = b.x - a.x, dz = b.z - a.z;
    const length = Math.hypot(dx, dz);
    return { x: a.x, z: a.z, y: a.y, dx, dz, dy: b.y - a.y, length };
  });
}

const roads = ROUTES.map((road) => ({ ...road, segments: segments(road.points) }));
const river = segments(RIVER_PATH, true);

function nearest(x: number, z: number, line: ReturnType<typeof segments>) {
  let distanceSq = Infinity;
  let elevation = 0;
  let dx = 0, dz = 0, sampleX = 0, sampleZ = 0;
  for (const s of line) {
    const vx = x - s.x, vz = z - s.z;
    const t = THREE.MathUtils.clamp((vx * s.dx + vz * s.dz) / (s.length * s.length), 0, 1);
    const d = (vx - s.dx * t) ** 2 + (vz - s.dz * t) ** 2;
    if (d >= distanceSq) continue;
    distanceSq = d;
    elevation = s.y + t * s.dy;
    dx = s.dx / s.length;
    dz = s.dz / s.length;
    sampleX = s.x + s.dx * t;
    sampleZ = s.z + s.dz * t;
  }
  return { distance: Math.sqrt(distanceSq), elevation, dx, dz, x: sampleX, z: sampleZ };
}

export function getRiverDistance(x: number, z: number): number {
  return LEGACY_VALLEY ? nearest(x, z, river).distance : Math.abs(x - 47.5);
}

function lakeDistance(x: number, z: number): number {
  return Math.hypot((x - lake.center[0]) / lake.radii[0], (z - lake.center[1]) / lake.radii[1]);
}

export function getPathWeight(x: number, z: number): number {
  if (!LEGACY_VALLEY) {
    return DISTRICT_TRAILS.some((trail) => Math.abs(x - trail.x) < trail.w / 2 &&
      Math.abs(z - trail.z) < trail.d / 2) ? .8 : 0;
  }
  let strength = 0;
  for (const road of roads) {
    const d = nearest(x, z, road.segments).distance;
    strength = Math.max(strength, (1 - smoothstep(road.width * .32, road.width * .72, d)) * (road.kind === 'trail' ? .78 : 1));
  }
  return strength;
}

export function getSquareWeight(x: number, z: number): number {
  const [cx, cz] = VALLEY.square;
  const sx = x - cx, sz = z - cz;
  return 1 - smoothstep(.81, 1.1, Math.max(Math.abs(sx + sz * .12) / 11.4, Math.abs(sz - sx * .12) / 9.8));
}

function pilotBasinCut(x: number, z: number): number {
  return smoothstep(77, 84, x) * (1 - smoothstep(10, 24, Math.abs(z + 113)));
}

function sculptHeight(x: number, z: number): number {
  if (!LEGACY_VALLEY) {
    const channel = smoothstep(36.5, 42, x) * (1 - smoothstep(53, 59, x));
    const inlet = smoothstep(65, 88, z) * smoothstep(16, 41, x);
    const ocean = smoothstep(78, 126, x);
    const inland = smoothstep(64, 173, Math.max(Math.abs(x + 10), Math.abs(z + 4)));
    const woodland = Math.exp(-(((x + 177) / 44) ** 2 + ((z - 156) / 39) ** 2));
    const quarry = Math.hypot((x + 186) / 38, (z + 122) / 33);
    let shelf = 2.2 + inland * (2.8 + fbm(x * .018, z * .018) * 9) + woodland * 19;
    const quarryBench = 3 + 3.3 * (smoothstep(.43, .50, quarry) + smoothstep(.68, .74, quarry) +
      smoothstep(.86, .92, quarry));
    shelf = THREE.MathUtils.lerp(shelf, quarryBench, 1 - smoothstep(.86, 1.25, quarry));
    for (const pad of DISTRICT_GRADES) {
      const edge = Math.max(Math.abs(x - pad.x) - pad.w / 2, Math.abs(z - pad.z) - pad.d / 2);
      shelf = THREE.MathUtils.lerp(shelf, pad.y, 1 - smoothstep(0, 21, edge));
    }
    const pond = millPondDistance(x, z);
    shelf = THREE.MathUtils.lerp(shelf, -2.4, 1 - smoothstep(.62, 1.35, pond));
    return THREE.MathUtils.lerp(shelf, -3.5, Math.max(channel, ocean, inlet, pilotBasinCut(x, z)));
  }
  const n = fbm(x * .018 + 3.1, z * .018 - 2.4);
  let h = 2.8 + (n - .4) * 5.5 + (fbm(x * .063, z * .063) - .5) * 1.1;
  const hill = (cx: number, cz: number, rx: number, rz: number) =>
    Math.exp(-(((x - cx) / rx) ** 2 + ((z - cz) / rz) ** 2));
  const terrace = (cx: number, cz: number, rx: number, rz: number, y: number) => {
    h = THREE.MathUtils.lerp(h, y, 1 - smoothstep(.67, 1.3, Math.hypot((x - cx) / rx, (z - cz) / rz)));
  };

  h += hill(-140, 65, 47, 64) * 11 + hill(-148, -126, 48, 57) * 15;
  h += hill(105, -172, 47, 34) * 31 + hill(-167, -34, 30, 58) * 17;
  h += hill(148, -22, 24, 33) * 10 + hill(172, 72, 23, 52) * 12;
  const crown = hill(-28, -166, 38, 31);
  h += crown * (53 + 8 * ridgedFbm(x * .064, z * .05)) + hill(-71, -158, 28, 27) * 17;
  h += smoothstep(165, 201, Math.max(Math.abs(x), Math.abs(z))) * (9 + 17 * n);
  h += hill(58, -166, 17, 15) * 24;

  terrace(...VALLEY.spawn, 49, 47, 13.5);
  terrace(...REGIONS.village.center, 56, 48, 2.6);
  terrace(...REGIONS.ruins.center, 31, 25, 4.4);
  terrace(...REGIONS.field.center, 24, 26, 3);
  terrace(...REGIONS.mill.center, 26, 23, 3.4);
  terrace(...REGIONS.farm.center, 35, 30, 3.7);
  terrace(...REGIONS.westFields.center, 28, 23, 5.9);

  const [qx, qz] = REGIONS.quarry.center;
  const quarry = Math.hypot((x - qx) / 31, (z - qz) / 26);
  const bench = 3.5 + 4 * (smoothstep(.39, .47, quarry) + smoothstep(.58, .66, quarry) + smoothstep(.77, .85, quarry));
  const northFace = smoothstep(-97, -128, z);
  h = THREE.MathUtils.lerp(h, bench + northFace * 2, (1 - smoothstep(.91, 1.28, quarry)) * (.45 + northFace * .55));
  const tunnelFloor = Math.max(Math.abs(x - cave.entrance[0]) / 7.5,
    Math.abs(z - (cave.entrance[1] - cave.length / 2)) / 16.5);
  h = THREE.MathUtils.lerp(h, cave.floor, 1 - smoothstep(.85, 1.36, tunnelFloor));

  let roadWeight = 0, roadElevation = 0;
  for (const road of roads) {
    const sample = nearest(x, z, road.segments);
    const w = 1 - smoothstep(road.width * .48 + .4, road.width * .72 + 5, sample.distance);
    if (w <= roadWeight) continue;
    roadWeight = w;
    roadElevation = sample.elevation;
  }
  h = THREE.MathUtils.lerp(h, roadElevation, roadWeight);
  for (const b of BUILDINGS) {
    if (b.style === 'gate') continue;
    const dx = x - b.x, dz = z - b.z;
    if (Math.abs(dx) > b.radius + 4 || Math.abs(dz) > b.radius + 4) continue;
    const u = Math.abs(dx * Math.cos(b.yaw) - dz * Math.sin(b.yaw));
    const v = Math.abs(dx * Math.sin(b.yaw) + dz * Math.cos(b.yaw));
    const mask = 1 - smoothstep(0, 3.8, Math.max(u - b.width * .54, v - b.depth * .54));
    const pad = b.id === 'forester' ? 9.7 : b.id === 'barn' ? 5.9 : b.id === 'farm' ? 3.7 :
      b.id === 'mill' ? 2.8 : b.id === 'fisher' ? 3.4 : b.id === 'quarry' ? 4 : 2.6;
    h = THREE.MathUtils.lerp(h, pad, mask);
  }

  const riverD = getRiverDistance(x, z);
  const shallowFord = 1 - smoothstep(2, 6, Math.abs(z - 153));
  const channel = (1 - smoothstep(2.3, 8.9, riverD)) * smoothstep(-148, -144, z);
  const riverBed = THREE.MathUtils.lerp(-1.65, .32, shallowFord);
  h = THREE.MathUtils.lerp(h, riverBed, channel);
  const basin = lakeDistance(x, z);
  if (basin < 1.23) {
    const bed = THREE.MathUtils.lerp(-2.95, .65, smoothstep(.42, 1, basin));
    h = Math.min(h, THREE.MathUtils.lerp(bed, 8, smoothstep(1, 1.23, basin)));
  }
  return h;
}

const heights = new Float32Array(stride * stride);
const baseHeights = new Float32Array(stride * stride);
heights.fill(NaN);
baseHeights.fill(NaN);
function gridHeight(ix: number, iz: number): number {
  const i = iz * stride + ix;
  if (Number.isNaN(heights[i])) {
    const h = sculptHeight(ix * step - halfSize, iz * step - halfSize);
    heights[i] = h;
    baseHeights[i] = h;
  }
  return heights[i];
}

function baseGridHeight(ix: number, iz: number): number {
  const i = iz * stride + ix;
  if (Number.isNaN(baseHeights[i])) gridHeight(ix, iz);
  return baseHeights[i];
}

/** Interpolate the same diagonal and vertex heights used by the terrain collider. */
export function getTerrainHeight(x: number, z: number): number {
  return sampleTerrainHeight(x, z, gridHeight);
}

export function getBaselineTerrainHeight(x: number, z: number): number {
  return sampleTerrainHeight(x, z, baseGridHeight);
}

function sampleTerrainHeight(x: number, z: number, heightAt: (ix: number, iz: number) => number): number {
  const gx = THREE.MathUtils.clamp((x + halfSize) / step, 0, divisions);
  const gz = THREE.MathUtils.clamp((z + halfSize) / step, 0, divisions);
  const ix = Math.min(Math.floor(gx), divisions - 1);
  const iz = Math.min(Math.floor(gz), divisions - 1);
  const u = gx - ix, v = gz - iz;
  const b = heightAt(ix, iz + 1), d = heightAt(ix + 1, iz);
  return u + v <= 1
    ? heightAt(ix, iz) * (1 - u - v) + b * v + d * u
    : heightAt(ix + 1, iz + 1) * (u + v - 1) + b * (1 - u) + d * (1 - v);
}

export function nearestAudibleWater(x: number,z: number): { x: number; z: number; distance: number } {
  if (!LEGACY_VALLEY) return { x: DISTRICT_DOCK + 1, z, distance: Math.abs(x - DISTRICT_DOCK - 1) };
  const channel = nearest(x,z,river);
  const lx = x-lake.center[0], lz = z-lake.center[1];
  const radius = Math.max(.001,lakeDistance(x,z));
  const shoreX = lake.center[0]+lx/radius*.97, shoreZ = lake.center[1]+lz/radius*.97;
  const distance = Math.hypot(x-shoreX,z-shoreZ);
  return distance < channel.distance ? { x:shoreX,z:shoreZ,distance } : channel;
}

export interface WaterSample {
  id: 'silverbrook' | 'lake-silverbrook' | 'mill-pond';
  kind: 'river' | 'lake';
  surfaceY: number;
  bedY: number;
  depth: number;
  flow: readonly [number, number];
}

function millPondDistance(x: number, z: number): number {
  return Math.hypot((x - MILL_POND.x) / MILL_POND.rx, (z - MILL_POND.z) / MILL_POND.rz);
}

export function waterAt(x: number, z: number): WaterSample | null {
  if (Math.abs(x) > halfSize || Math.abs(z) > halfSize) return null;
  if (!LEGACY_VALLEY) {
    const bedY = getTerrainHeight(x, z);
    const depth = waterLevel - bedY;
    if (depth <= 0) return null;
    const pond = millPondDistance(x, z) < 1.35;
    if (pond) return { id: 'mill-pond', kind: 'lake', surfaceY: waterLevel, bedY, depth, flow: [0, 0] };
    return x > 32 && (x < 59 || x > 82 || z > 68 || pilotBasinCut(x, z) > 0) ?
      { id: 'silverbrook', kind: 'river', surfaceY: waterLevel, bedY, depth, flow: [0, .38] } : null;
  }
  if (x < 44 || z < -149) return null;
  const bedY = getTerrainHeight(x, z);
  const depth = waterLevel - bedY;
  if (depth <= 0) return null;
  const basin = lakeDistance(x, z) <= 1.04;
  const { dx, dz } = nearest(x, z, river);
  return { id: basin ? 'lake-silverbrook' : 'silverbrook', kind: basin ? 'lake' : 'river',
    surfaceY: waterLevel, bedY, depth, flow: basin ? [dx * .13, dz * .13] : [dx, dz] };
}

export function isInWaterZone(x: number, z: number): boolean {
  return waterAt(x, z) !== null;
}

export function isTerrainUneditableAt(x: number, z: number): boolean {
  if (Math.abs(x) > halfSize - 3 || Math.abs(z) > halfSize - 3) return true;
  const gx = THREE.MathUtils.clamp((x + halfSize) / step, 0, divisions);
  const gz = THREE.MathUtils.clamp((z + halfSize) / step, 0, divisions);
  const baseY = baseGridHeight(Math.round(gx), Math.round(gz));
  if (baseY > 36) return true;
  if (!LEGACY_VALLEY) return false;
  const insideCave =
    Math.abs(x - cave.entrance[0]) < 9.5 &&
    z < cave.entrance[1] + 1.5 &&
    z > cave.entrance[1] - cave.length - 3;
  return insideCave;
}

export function isBuildingFootprintProtected(x: number, z: number, radius = 0): boolean {
  if (!LEGACY_VALLEY) {
    return EXPANSION_BUILDINGS.some((building) => Math.abs(x - building.x) < building.width / 2 + radius &&
      Math.abs(z - building.z) < building.depth / 2 + radius) ||
      (Math.abs(x - 16) < 8.6 + radius && Math.abs(z + 18) < 7.9 + radius) ||
      (Math.abs(x + 11.5) < 3.3 + radius && Math.abs(z + 19) < 3.2 + radius);
  }
  for (const b of BUILDINGS) {
    if (b.style === 'gate') continue;
    const dx = x - b.x;
    const dz = z - b.z;
    const reach = Math.max(b.width, b.depth) * 0.58 + radius;
    if (Math.abs(dx) > reach || Math.abs(dz) > reach) continue;
    const u = Math.abs(dx * Math.cos(b.yaw) - dz * Math.sin(b.yaw));
    const v = Math.abs(dx * Math.sin(b.yaw) + dz * Math.cos(b.yaw));
    if (u < b.width * 0.56 + radius && v < b.depth * 0.56 + radius) return true;
  }
  return false;
}

export function terrainSurfaceAt(x: number, z: number) {
  if (Math.abs(x) > halfSize || Math.abs(z) > halfSize) return null;
  const y = getTerrainHeight(x, z);
  const dx = getTerrainHeight(x + .2, z) - getTerrainHeight(x - .2, z);
  const dz = getTerrainHeight(x, z + .2) - getTerrainHeight(x, z - .2);
  const normal = new THREE.Vector3(-dx, .4, -dz).normalize();
  return { point: new THREE.Vector3(x, y, z), normal, regionId: regionAt(x, z),
    material: normal.y < .79 || y > 29 || (!LEGACY_VALLEY && inDistrictStreet(x, z)) ? 'stone' : getPathWeight(x, z) > .5 ? 'soil' : 'grass',
    support: true, editable: !isTerrainUneditableAt(x, z) } as const;
}

function createTerrainDetailTextures(): {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
} {
  const size = 256;
  const c1 = document.createElement('canvas');
  c1.width = size;
  c1.height = size;
  const ctx1 = c1.getContext('2d')!;
  ctx1.fillStyle = '#f2f2f2';
  ctx1.fillRect(0, 0, size, size);
  for (let i = 0; i < 2400; i++) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    const v = 220 + Math.floor(Math.random() * 35);
    ctx1.fillStyle = `rgb(${v},${v},${v})`;
    ctx1.fillRect(x, y, 2 + Math.random() * 4, 2 + Math.random() * 4);
  }
  const map = new THREE.CanvasTexture(c1);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(16, 16);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;

  const c2 = document.createElement('canvas');
  c2.width = size;
  c2.height = size;
  const ctx2 = c2.getContext('2d')!;
  ctx2.fillStyle = '#808080';
  ctx2.fillRect(0, 0, size, size);
  for (let i = 0; i < 2000; i++) {
    const v = 90 + Math.floor(Math.random() * 80);
    ctx2.fillStyle = `rgb(${v},${v},${v})`;
    ctx2.fillRect(Math.random() * size, Math.random() * size, 2 + Math.random() * 3, 2 + Math.random() * 3);
  }
  const bumpMap = new THREE.CanvasTexture(c2);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(16, 16);
  bumpMap.anisotropy = 8;

  return { map, bumpMap };
}

const SKY_VERT = /* glsl */ `
  varying vec3 vWorldDir;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldDir = position;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const SKY_FRAG = /* glsl */ `
  uniform vec3 uSunDir;
  uniform vec3 uHorizon;
  uniform vec3 uZenith;
  uniform vec3 uWind;
  uniform float uDay;
  uniform float uCloud;
  uniform float uFlash;
  uniform float uTime;
  uniform sampler2D uSkyCover;
  uniform float uSkyCoverReady;
  varying vec3 vWorldDir;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  void main() {
    vec3 dir = normalize(vWorldDir);
    float h = clamp(dir.y, 0.0, 1.0);

    vec3 col = mix(uHorizon, uZenith, smoothstep(0.0, 0.51, h));
    vec3 sun = normalize(uSunDir);
    float daylight = uDay * (1.0 - uCloud * .82);
    float sunDot = max(dot(dir, sun), 0.0);
    col += vec3(1., .61, .27) * daylight * pow(sunDot, 13.0) * .33;
    col += vec3(1.5, 1.18, 0.85) * daylight * smoothstep(.99925,.9997,sunDot);
    float moon = max(dot(dir, normalize(vec3(-sun.x,-sun.y,.38))), 0.);
    col += vec3(.51,.62,.82) * (1.-uDay) * smoothstep(.9996,.99985,moon);
    vec2 tile = vec2(atan(dir.z,dir.x)*180., dir.y*550.);
    float star = step(.995, hash21(floor(tile))) * (1.-smoothstep(.10,.31,length(fract(tile)-.5)));
    col += star * (.35 + .25 * noise(tile)) * (1.-uDay) * (1.-uCloud) * smoothstep(.02,.24,h);
    if (dir.y > .02) {
      vec2 uv = dir.xz / (dir.y + .22) * 1.27 - uWind.xz * uTime * .011;
      float c = noise(uv) * .62 + noise(uv*2.3+4.1)*.29 + noise(uv*5.2)*.09;
      vec2 pano = vec2(atan(dir.z,dir.x)*.15915494+.5,
        .5+asin(clamp(dir.y,-1.,1.))*.31830989);
      pano.x += dot(uWind.xz,vec2(.61,.49))*uTime*.00082;
      vec2 imported = texture2D(uSkyCover,pano).rg;
      float skyDensity = mix(imported.r,imported.g,smoothstep(.28,.89,uCloud));
      c = mix(c, .37 + skyDensity*.65, uSkyCoverReady*.75);
      float mask = smoothstep(.55-uCloud*.28,.75-uCloud*.26,c) * smoothstep(.022,.19,h);
      vec3 cloud = mix(vec3(.032,.044,.076), mix(vec3(.71,.75,.72), vec3(.32,.37,.42),uCloud),uDay);
      col = mix(col, cloud, mask * (.45+uCloud*.45));
    }
    col += vec3(.34,.38,.52)*uFlash*(.45+.55*h);
    gl_FragColor = vec4(col, 1.0);
  }
`;

export interface TerrainChunkRecord {
  index: number;
  cx: number;
  cz: number;
  minX: number;
  minZ: number;
  geom: THREE.BufferGeometry;
  mesh: THREE.Mesh;
  collider: RAPIER.Collider;
  indices: Uint32Array;
}

export interface TerrainEditPatch {
  revision: number;
  minIx: number;
  maxIx: number;
  minIz: number;
  maxIz: number;
  prevHeights: Float32Array;
  nextHeights: Float32Array;
}

export interface TerrainEditOptions {
  x: number;
  z: number;
  radius: number;
  deltaY: number;
  innerRatio?: number;
  protectBuildings?: boolean;
  profile?: (x: number, z: number, current: number) => number;
  safetyCollider?: RAPIER.Collider;
  extractVolume?: number;
  validatePreCommit?: (deltaAt: (px: number, pz: number) => number) => string | null;
}

export interface TerrainEditResult {
  ok: boolean;
  reason?: string;
  revision: number;
  editedSamples: number;
  chunksUpdated: number;
}

const colSunGrass = new THREE.Color(CONFIG.palette.grassSunlit);
const colShadowGrass = new THREE.Color(CONFIG.palette.grassShadow);
const colDirtRoad = new THREE.Color(0x9d8563);
const colCobbleBase = new THREE.Color(0xd5c8b2);
const colCliffRock = new THREE.Color(0xa59a80);
const colStrata = new THREE.Color(0x686454);
const colFarm = new THREE.Color(0x695238);
const colRiverBed = new THREE.Color(0x718976);
const colForest = new THREE.Color(0x516f51);
const colBank = new THREE.Color(0xb2aa78);
const colExposedEarth = new THREE.Color(0x7b6447);
const colRaisedStone = new THREE.Color(0x968971);

function computeTerrainVertexColor(
  wx: number,
  wy: number,
  wz: number,
  baseWy: number,
  tmpColor: THREE.Color
): void {
  const grassMix = fbm(wx * 0.045, wz * 0.045);
  if (!LEGACY_VALLEY) {
    const grass = Math.abs(wx + 27) < 14 && Math.abs(wz - 4) < 18;
    const street = inDistrictStreet(wx, wz);
    const developed = wx > -48 && wx < 79 && wz > -62 && wz < 64 ||
      (wx > -157 && wx < -87 && wz > -101 && wz < -24) ||
      (wx > -49 && wx < 30 && wz > -143 && wz < -94);
    const trail = !street && getPathWeight(wx, wz) > 0;
    const bank = (wx > 34 || millPondDistance(wx, wz) < 1.4) && wy < 1.55;
    const quarry = Math.hypot((wx + 186) / 38, (wz + 122) / 33) < 1;
    tmpColor.setHex(wy < .67 ? 0x3e6568 : bank ? 0xb4a080 : street ? 0x363e46 : trail ? 0x9a896b :
      quarry ? 0x85817a : grass ? 0x66816c : developed ? 0x83878a : wx < -121 && wz > 98 ? 0x526c56 : 0x637a6b);
    tmpColor.multiplyScalar(.87 + grassMix * .23);
    const disturbed = Math.min(Math.abs(wy - baseWy) * .72, 1);
    tmpColor.lerp(wy < baseWy ? colExposedEarth : colRaisedStone, disturbed);
    return;
  }
  tmpColor.copy(colShadowGrass).lerp(colSunGrass, 0.35 + grassMix * 0.65);
  const woods = 1 - smoothstep(22, 62, Math.hypot(wx + 106, wz + 135));
  tmpColor.lerp(colForest, woods * (0.32 + grassMix * 0.32));
  const nearWet = Math.min(getRiverDistance(wx, wz), (lakeDistance(wx, wz) - 1) * 30 + 6);
  const gravel = (1 - smoothstep(6.1, 10.3, nearWet)) * smoothstep(0.4, 1.7, wy);
  tmpColor.lerp(colBank, gravel * (0.36 + 0.32 * grassMix));
  const yard = Math.hypot(wx - 92, wz + 72);
  const yardWear = (1 - smoothstep(8.4, 13.6, yard)) * (0.28 + grassMix * 0.35);
  tmpColor.lerp(colDirtRoad, yardWear);

  const pathW = getPathWeight(wx, wz);
  if (pathW > 0.01) {
    tmpColor.lerp(colDirtRoad, pathW * 0.88);
  }

  for (const plot of FIELD_PLOTS) {
    if (plot.kind !== 'grain') continue;
    const edge = Math.max(Math.abs(wx - plot.center[0]) / (plot.size[0] / 2), Math.abs(wz - plot.center[1]) / (plot.size[1] / 2));
    tmpColor.lerp(colFarm, (1 - smoothstep(.85, 1, edge)) * (1 - pathW) * .88);
  }
  const insideCave = Math.abs(wx - cave.entrance[0]) < 5.5 &&
    wz < cave.entrance[1] + .8 && wz > cave.entrance[1] - cave.length;
  if (insideCave) tmpColor.lerp(colStrata, .74 + grassMix * .19);
  const squareW = getSquareWeight(wx, wz);
  if (squareW > 0.01) {
    tmpColor.lerp(colCobbleBase, squareW * 0.9);
  }

  if (wy < CONFIG.world.waterLevel + 0.35) {
    const wet = smoothstep(CONFIG.world.waterLevel + 0.35, -0.5, wy);
    tmpColor.lerp(colRiverBed, wet * 0.85);
  }

  const hx = getTerrainHeight(wx + 1.5, wz) - getTerrainHeight(wx - 1.5, wz);
  const hz = getTerrainHeight(wx, wz + 1.5) - getTerrainHeight(wx, wz - 1.5);
  const slope = Math.hypot(hx, hz) / 3.0;
  if (slope > 0.45 || wy > 23) {
    const rockT = Math.max(smoothstep(.44, .9, slope), smoothstep(23, 37, wy));
    tmpColor.lerp(colCliffRock, rockT * .9).lerp(colStrata, rockT * .36 *
      smoothstep(.15, .9, Math.sin(wy * 1.4 + wx * .057 + wz * .016)));
    tmpColor.lerp(colDirtRoad, pathW * .56);
  }

  const delta = wy - baseWy;
  const absDelta = Math.abs(delta);
  if (absDelta > 0.06) {
    const expose = smoothstep(0.06, 0.45, absDelta);
    if (delta < 0) {
      tmpColor.lerp(colExposedEarth, expose * 0.82);
    } else {
      tmpColor.lerp(colRaisedStone, expose * 0.78);
    }
    if (slope > 0.35) {
      tmpColor.lerp(colStrata, expose * smoothstep(0.35, 0.95, slope) * 0.55);
    }
  }
}

export class TerrainSystem {
  private readonly uniforms = {
    uTime: { value: 0 }, uSunDir: { value: new THREE.Vector3() },
    uHorizon: { value: new THREE.Color() }, uZenith: { value: new THREE.Color() },
    uWind: { value: new THREE.Vector3() }, uDay: { value: 1 }, uFog: { value: 0 },
    uCloud: { value: 0 }, uFlash: { value: 0 }, uRain: { value: 0 },
  };
  private terrainMaterial?: THREE.MeshStandardMaterial;
  private water?: ValleyWater;
  private fallsSpray?: THREE.Points;
  private waterQuality: QualityPreset = 'high';
  private readonly reflectionExclusions: THREE.Object3D[] = [];
  private readonly drawSize = new THREE.Vector2();
  private skyUpdated = false;
  private terrainColliders: RAPIER.Collider[] = [];
  private chunks: TerrainChunkRecord[] = [];
  private modifiedChunks = new Set<number>();
  private editPatches: TerrainEditPatch[] = [];
  public editRevision = 0;

  public build(group: THREE.Group, physics: PhysicsRegistry, sprayMap: THREE.Texture): THREE.Mesh {
    const pixel = new THREE.DataTexture(new Uint8Array([0,0,0,255]),1,1);
    pixel.needsUpdate = true;
    const sky = { uSkyCover: { value: pixel as THREE.Texture }, uSkyCoverReady: { value: 0 } };
    new THREE.TextureLoader().load('./assets/sky/silverbrook-cloud-cover.png', (texture) => {
      texture.wrapS = THREE.RepeatWrapping;
      texture.wrapT = THREE.ClampToEdgeWrapping;
      sky.uSkyCover.value = texture;
      sky.uSkyCoverReady.value = 1;
      this.skyUpdated = true;
      pixel.dispose();
    }, undefined, () => {});
    const skyDome = new THREE.Mesh(
      new THREE.SphereGeometry(760, 32, 20),
      new THREE.ShaderMaterial({
        uniforms: { ...this.uniforms, ...sky },
        vertexShader: SKY_VERT,
        fragmentShader: SKY_FRAG,
        side: THREE.BackSide,
        depthWrite: false,
        fog: false,
      })
    );
    group.add(skyDome);

    const detail = createTerrainDetailTextures();
    const terrainMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: detail.map,
      bumpMap: detail.bumpMap,
      bumpScale: 0.06,
      roughness: 0.92,
      metalness: 0.0,
    });

    this.terrainMaterial = terrainMat;
    const half = CONFIG.world.halfSize;
    const chunkSize = CONFIG.world.chunkSize;
    const chunksPerSide = Math.round(CONFIG.world.size / chunkSize);
    const segs = subdivisions;
    const tmpColor = new THREE.Color();

    // Ensure every vertex sample is populated coherently before building chunks
    for (let iz = 0; iz <= divisions; iz++) {
      for (let ix = 0; ix <= divisions; ix++) {
        gridHeight(ix, iz);
      }
    }

    for (let cz = 0; cz < chunksPerSide; cz++) {
      for (let cx = 0; cx < chunksPerSide; cx++) {
        const minX = -half + cx * chunkSize;
        const minZ = -half + cz * chunkSize;

        const geom = new THREE.PlaneGeometry(chunkSize, chunkSize, segs, segs);
        geom.rotateX(-Math.PI / 2);

        const posAttr = geom.getAttribute('position') as THREE.BufferAttribute;
        const count = posAttr.count;
        const colors = new Float32Array(count * 3);

        for (let i = 0; i < count; i++) {
          const wx = minX + chunkSize * 0.5 + posAttr.getX(i);
          const wz = minZ + chunkSize * 0.5 + posAttr.getZ(i);
          const wy = getTerrainHeight(wx, wz);
          posAttr.setXYZ(i, wx, wy, wz);
          computeTerrainVertexColor(wx, wy, wz, wy, tmpColor);
          colors[i * 3] = tmpColor.r;
          colors[i * 3 + 1] = tmpColor.g;
          colors[i * 3 + 2] = tmpColor.b;
        }

        geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
        const normals = geom.getAttribute('normal');
        for (let i = 0; i < count; i++) {
          const x = posAttr.getX(i), z = posAttr.getZ(i);
          const normal = new THREE.Vector3(getTerrainHeight(x - step, z) - getTerrainHeight(x + step, z),
            step * 2, getTerrainHeight(x, z - step) - getTerrainHeight(x, z + step)).normalize();
          normals.setXYZ(i, normal.x, normal.y, normal.z);
        }

        const mesh = new THREE.Mesh(geom, terrainMat);
        mesh.receiveShadow = true;
        group.add(mesh);

        const verts = posAttr.array as Float32Array;
        const idxAttr = geom.getIndex()!;
        const indices = new Uint32Array(idxAttr.array);
        const colDesc = RAPIER.ColliderDesc.trimesh(verts, indices)
          .setFriction(0.88)
          .setRestitution(0.02);
        const col = physics.world.createCollider(colDesc);
        physics.tagTerrain(col);
        this.terrainColliders.push(col);
        this.chunks.push({
          index: cz * chunksPerSide + cx,
          cx,
          cz,
          minX,
          minZ,
          geom,
          mesh,
          collider: col,
          indices,
        });
      }
    }

    this.water = new ValleyWater(group, this.buildWaterSurface(), this.uniforms);

    if (!LEGACY_VALLEY) return skyDome;

    // Waterfall cascade
    const waterfallMat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uDay;
        uniform float uCloud;
        varying vec2 vUv;
        void main() {
          float lane = sin(vUv.x*41.+sin(vUv.x*13.)*2.)*.5+.5;
          float flow = .5+.5*sin(vUv.y*41.+uTime*8.+lane*8.);
          float churn = pow(flow,4.)*.35 + smoothstep(.64,.91,lane)*.39;
          float white = (1.-smoothstep(.02,.38,vUv.y))*.44+(1.-vUv.y)*.05;
          vec3 col = mix(vec3(.19,.50,.54), vec3(.74,.89,.87),clamp(churn+white,0.,1.));
          float edge = smoothstep(.0,.13,vUv.x)*(1.-smoothstep(.87,1.,vUv.x));
          float ends = smoothstep(0.,.11,vUv.y) * (1.-smoothstep(.94,1.,vUv.y));
          gl_FragColor = vec4(col * mix(.23,.91,uDay)*(1.0-.19*uCloud), edge * ends * (.49+churn*.38));
        }
      `,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    for (const [width,lipOffset,footOffset] of [[4.5,-.7,-1.1],[2.6,2.45,1.8]]) {
      const geometry = new THREE.PlaneGeometry(width,1,10,32);
      const vertices = geometry.attributes.position;
      for (let i = 0; i < vertices.count; i++) {
        const t = vertices.getY(i)+.5;
        const z = THREE.MathUtils.lerp(VALLEY.falls.footZ,VALLEY.falls.topZ,t);
        const center = VALLEY.falls.center[0] + (1-t)*1.25;
        const x = center + THREE.MathUtils.lerp(footOffset,lipOffset,t) + vertices.getX(i)*(.68+t*.22);
        const skin = .105 + .12*Math.sin(t*Math.PI);
        vertices.setXYZ(i,x,Math.max(waterLevel+.021,getTerrainHeight(x,z)+skin),z);
      }
      const ribbon = new THREE.Mesh(geometry,waterfallMat);
      ribbon.renderOrder = 4;
      group.add(ribbon);
      this.reflectionExclusions.push(ribbon);
    }
    this.buildFallsSpray(group,sprayMap);

    // Sculpted natural FBM Mountain Ring (replaces geometric cones!)
    this.buildSculptedMountains(group);
    return skyDome;
  }

  public consumeSkyUpdate(): boolean {
    const updated = this.skyUpdated;
    this.skyUpdated = false;
    return updated;
  }

  public setWaterQuality(quality: QualityPreset): void {
    this.waterQuality = quality;
    this.water?.setQuality(quality);
    this.fallsSpray?.geometry.setDrawRange(0, quality === 'low' ? 28 : quality === 'medium' ? 66 : 104);
  }

  public excludeFromReflection(object: THREE.Object3D): void { this.reflectionExclusions.push(object); }

  public prepareWater(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera): void {
    renderer.getDrawingBufferSize(this.drawSize);
    if (this.fallsSpray) (this.fallsSpray.material as THREE.ShaderMaterial).uniforms.uScreenHeight.value = this.drawSize.y;
    const weatherKey = Math.round(this.uniforms.uDay.value * 18) +
      Math.round(this.uniforms.uCloud.value * 20) * 23 + Math.round(this.uniforms.uFog.value * 16) * 713;
    this.water?.prepare(renderer,scene,camera,this.waterQuality,weatherKey,this.reflectionExclusions);
  }

  public splash(position: THREE.Vector3, strength: number): void {
    if (waterAt(position.x,position.z)) this.water?.splash(position.x,position.z,this.uniforms.uTime.value,strength);
  }

  private buildFallsSpray(group: THREE.Group, map: THREE.Texture): void {
    const x = VALLEY.falls.center[0] + 1.25;
    const z = VALLEY.falls.footZ + .5;
    const n = 104, seed = new Float32Array(n*3), pos = new Float32Array(n*3);
    for (let i = 0; i < n*3; i++) seed[i] = hash2(i,11.2);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.BufferAttribute(pos,3));
    geometry.setAttribute('spraySeed',new THREE.BufferAttribute(seed,3));
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0,2,0),14);
    const spray = new THREE.Points(geometry,new THREE.ShaderMaterial({
      uniforms: { ...this.uniforms, uMap: { value: map }, uScreenHeight: { value: 720 } },
      transparent: true, depthWrite: false,
      vertexShader: /* glsl */ `
        uniform float uTime;
        uniform float uScreenHeight;
        uniform vec3 uWind;
        attribute vec3 spraySeed;
        varying float opacity;
        void main() {
          float t=fract(spraySeed.x+uTime*(.44+spraySeed.y*.39));
          float mist=step(.61,spraySeed.z);
          float spread=(spraySeed.y-.5)*(3.4+t*8.);
          vec3 p=vec3(spread,t*(1.-t)*(2.2+spraySeed.z*7.)+mist*t*.9,t*(1.+spraySeed.y*3.2));
          p.xz+=uWind.xz*t*t*(1.+mist*2.);
          vec4 mv=modelViewMatrix*vec4(p,1.);
          gl_Position=projectionMatrix*mv;
          gl_PointSize=clamp(uScreenHeight*(.27+mist*(.65+t*.8))/max(1.,-mv.z),1.,66.);
          opacity=(1.-t)*smoothstep(0.,.12,t)*mix(.29,.18,mist)*smoothstep(3.,10.,-mv.z)*(1.-smoothstep(65.,115.,-mv.z));
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        uniform float uDay;
        varying float opacity;
        void main() {
          float mask=texture2D(uMap,gl_PointCoord).a;
          gl_FragColor=vec4(vec3(.70,.85,.86)*mix(.35,1.,uDay),mask*opacity);
        }
      `,
    }));
    spray.name = 'Silverbrook waterfall spray';
    spray.position.set(x,Math.max(VALLEY.waterLevel,getTerrainHeight(x,z))+.10,z);
    spray.renderOrder = 7;
    this.fallsSpray = spray;
    this.reflectionExclusions.push(spray);
    group.add(spray);
  }

  private buildWaterSurface(): THREE.BufferGeometry[] {
    type Bed = readonly [x: number, z: number, depth: number];
    const geometries: THREE.BufferGeometry[] = [];
    const startX = LEGACY_VALLEY ? Math.ceil((halfSize + 43) / step) : 0;
    const startZ = LEGACY_VALLEY ? (halfSize - 150) / step : 0;
    for (let row = startZ; row < divisions; row += subdivisions) {
      for (let col = startX; col < divisions; col += subdivisions) {
        const positions: number[] = [], depth: number[] = [], indices: number[] = [], flow: number[] = [];
        if (!LEGACY_VALLEY && col * step - halfSize >= 127) {
          // Deep water beyond the terrain shelf has uniform depth and flow.
          // Keep the close shoreline triangulation for exact clippings.
          const west = col * step - halfSize, east = Math.min(divisions, col + subdivisions) * step - halfSize;
          const north = row * step - halfSize, south = Math.min(divisions, row + subdivisions) * step - halfSize;
          positions.push(west, waterLevel, north, west, waterLevel, south, east, waterLevel, north, east, waterLevel, south);
          depth.push(...Array<number>(4).fill(waterLevel + 3.5));
          flow.push(0, .38, 0, .38, 0, .38, 0, .38);
          indices.push(0, 1, 2, 2, 1, 3);
        }
        const clip = (triangle: Bed[]) => {
          const wet: Bed[] = [];
          for (let i = 0; i < 3; i++) {
            const a = triangle[i], b = triangle[(i + 1) % 3];
            if (a[2] > 0) wet.push(a);
            if ((a[2] > 0) !== (b[2] > 0)) {
              const t = a[2] / (a[2] - b[2]);
              wet.push([THREE.MathUtils.lerp(a[0], b[0], t), THREE.MathUtils.lerp(a[1], b[1], t), 0]);
            }
          }
          const first = depth.length;
          for (const [x, z, d] of wet) {
            positions.push(x, waterLevel, z);
            depth.push(d);
            if (LEGACY_VALLEY) {
              const { dx, dz } = nearest(x,z,river);
              const rate = THREE.MathUtils.smoothstep(lakeDistance(x,z),.66,1.08)*.90+.10;
              flow.push(dx*rate,dz*rate);
            } else flow.push(0, millPondDistance(x, z) < 1.35 ? 0 : .38);
          }
          for (let i = 2; i < wet.length; i++) indices.push(first, first + i - 1, first + i);
        };
        const coarse = indices.length > 0;
        for (let iz = row; !coarse && iz < Math.min(divisions,row+subdivisions); iz++) {
          for (let ix = col; ix < Math.min(divisions,col+subdivisions); ix++) {
            const x = ix * step - halfSize, z = iz * step - halfSize;
            if (!LEGACY_VALLEY && x < 31 && millPondDistance(x, z) > 1.45) continue;
            const a: Bed = [x, z, waterLevel - gridHeight(ix, iz)];
            const b: Bed = [x, z + step, waterLevel - gridHeight(ix, iz + 1)];
            const c: Bed = [x + step, z + step, waterLevel - gridHeight(ix + 1, iz + 1)];
            const d: Bed = [x + step, z, waterLevel - gridHeight(ix + 1, iz)];
            if (Math.max(a[2], b[2], c[2], d[2]) <= 0) continue;
            clip([a, b, d]);
            clip([b, c, d]);
          }
        }
        if (!indices.length) continue;
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
        geometry.setAttribute('depthBelowSurface',new THREE.Float32BufferAttribute(depth,1));
        geometry.setAttribute('waterFlow',new THREE.Float32BufferAttribute(flow,2));
        geometry.setIndex(indices);
        geometries.push(geometry);
      }
    }
    return geometries;
  }

  private buildSculptedMountains(group: THREE.Group): void {
    const radialSegs = 28;
    const angularSegs = 140;
    const outerR = 470;
    const apronR = 750;
    const valleyEdge = CONFIG.world.halfSize - 3;

    const geom = new THREE.BufferGeometry();
    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];

    const colBase = new THREE.Color(0x5b7f6c);
    const colMid = new THREE.Color(0x6b8da1);
    const colHigh = new THREE.Color(0x8fb0c7);
    const colPeak = new THREE.Color(0xcde0ec);
    const tmp = new THREE.Color();

    const bearings = Array.from({ length: angularSegs + 1 }, (_, index) => {
      const angle = index / angularSegs * Math.PI * 2;
      const dx = Math.cos(angle);
      const dz = Math.sin(angle);
      const innerR = valleyEdge / Math.max(Math.abs(dx), Math.abs(dz));
      const foothill = getTerrainHeight(dx * innerR, dz * innerR) - 0.75;
      return { dx, dz, innerR, foothill };
    });

    for (let rIdx = 0; rIdx <= radialSegs + 1; rIdx++) {
      const rt = Math.min(1, rIdx / radialSegs);
      const apron = rIdx > radialSegs;

      for (const { dx, dz, innerR, foothill } of bearings) {
        // Overlap the square terrain just below its surface so the vista has no exposed rim.
        const radius = apron ? apronR : THREE.MathUtils.lerp(innerR, outerR, rt);
        const x = dx * radius;
        const z = dz * radius;

        // North ridge taller than south valley vista
        const northBias = 0.75 + 0.55 * Math.max(0, -dz);
        const ridge = ridgedFbm(x * 0.0085 + 2.1, z * 0.0085 - 1.4);
        const detail = fbm(x * 0.025, z * 0.025) * 14;
        const envelope = Math.sin(Math.min(1, rt * 1.1) * Math.PI * 0.85);
        const summit = -4 + (ridge * 115 * northBias + detail) * envelope + rt * 14;
        const y = apron ? -8 : THREE.MathUtils.lerp(foothill, summit, smoothstep(0, 0.28, rt));

        positions.push(x, y, z);

        if (y < 22) {
          tmp.copy(colBase).lerp(colMid, smoothstep(0, 22, y));
        } else if (y < 68) {
          tmp.copy(colMid).lerp(colHigh, smoothstep(22, 68, y));
        } else {
          tmp.copy(colHigh).lerp(colPeak, smoothstep(68, 108, y));
        }
        colors.push(tmp.r, tmp.g, tmp.b);
      }
    }

    const rowStride = angularSegs + 1;
    for (let rIdx = 0; rIdx <= radialSegs; rIdx++) {
      for (let aIdx = 0; aIdx < angularSegs; aIdx++) {
        const a = rIdx * rowStride + aIdx;
        const b = a + 1;
        const c = (rIdx + 1) * rowStride + aIdx;
        const d = c + 1;
        indices.push(a, b, c, b, d, c);
      }
    }

    geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geom.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geom.setIndex(indices);
    geom.computeVertexNormals();

    const mtnMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.96,
      metalness: 0.0,
    });
    const mtnMesh = new THREE.Mesh(geom, mtnMat);
    group.add(mtnMesh);
  }

  public update(state: EnvironmentState): void {
    this.uniforms.uTime.value = state.elapsed;
    this.uniforms.uSunDir.value.copy(state.sunDirection);
    this.uniforms.uHorizon.value.copy(state.horizon);
    this.uniforms.uZenith.value.copy(state.zenith);
    this.uniforms.uWind.value.copy(state.windVector);
    this.uniforms.uDay.value = state.daylight;
    this.uniforms.uCloud.value = state.cloud;
    this.uniforms.uFog.value = state.fog;
    this.uniforms.uFlash.value = state.flash;
    this.uniforms.uRain.value = state.rain;
    if (this.terrainMaterial) {
      this.terrainMaterial.roughness = .94 - state.wetness * .35;
      this.terrainMaterial.color.setScalar(1 - state.wetness * .19);
    }
  }

  private rebuildChunk(chunk: TerrainChunkRecord, physics: PhysicsRegistry): void {
    const posAttr = chunk.geom.getAttribute('position') as THREE.BufferAttribute;
    const colAttr = chunk.geom.getAttribute('color') as THREE.BufferAttribute;
    const normAttr = chunk.geom.getAttribute('normal') as THREE.BufferAttribute;
    const tmpColor = new THREE.Color();
    const count = posAttr.count;
    const twoStep = step * 2;

    for (let i = 0; i < count; i++) {
      const wx = posAttr.getX(i);
      const wz = posAttr.getZ(i);
      const gx = Math.round(THREE.MathUtils.clamp((wx + halfSize) / step, 0, divisions));
      const gz = Math.round(THREE.MathUtils.clamp((wz + halfSize) / step, 0, divisions));
      const wy = gridHeight(gx, gz);
      const baseWy = baseGridHeight(gx, gz);
      posAttr.setY(i, wy);
      computeTerrainVertexColor(wx, wy, wz, baseWy, tmpColor);
      colAttr.setXYZ(i, tmpColor.r, tmpColor.g, tmpColor.b);

      const nx = gridHeight(Math.max(0, gx - 1), gz) - gridHeight(Math.min(divisions, gx + 1), gz);
      const nz = gridHeight(gx, Math.max(0, gz - 1)) - gridHeight(gx, Math.min(divisions, gz + 1));
      const invLen = 1 / Math.hypot(nx, twoStep, nz);
      normAttr.setXYZ(i, nx * invLen, twoStep * invLen, nz * invLen);
    }
    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
    normAttr.needsUpdate = true;
    chunk.geom.computeBoundingBox();
    chunk.geom.computeBoundingSphere();

    const oldCol = chunk.collider;
    const colIdx = this.terrainColliders.indexOf(oldCol);
    physics.world.removeCollider(oldCol, true);
    const verts = new Float32Array(posAttr.array);
    const newDesc = RAPIER.ColliderDesc.trimesh(verts, chunk.indices)
      .setFriction(0.88)
      .setRestitution(0.02);
    const newCol = physics.world.createCollider(newDesc);
    physics.tagTerrain(newCol);
    chunk.collider = newCol;
    if (colIdx >= 0) this.terrainColliders[colIdx] = newCol;
  }

  public applyTerrainEdit(
    physics: PhysicsRegistry,
    params: TerrainEditOptions
  ): TerrainEditResult {
    const { x, z, radius, deltaY } = params;
    if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(radius) || !Number.isFinite(deltaY) || radius <= 0.1 || (!params.profile && Math.abs(deltaY) < 0.01)) {
      return { ok: false, reason: 'Invalid edit', revision: this.editRevision, editedSamples: 0, chunksUpdated: 0 };
    }
    if (isTerrainUneditableAt(x, z)) {
      return { ok: false, reason: 'Uneditable rock face', revision: this.editRevision, editedSamples: 0, chunksUpdated: 0 };
    }
    if (params.protectBuildings !== false && isBuildingFootprintProtected(x, z, radius * 0.72)) {
      return { ok: false, reason: 'Building footprint protected', revision: this.editRevision, editedSamples: 0, chunksUpdated: 0 };
    }

    const inner = radius * THREE.MathUtils.clamp(params.innerRatio ?? 0.28, 0, 0.85);
    const heightAfter = (ix: number, iz: number) => {
      const wx = ix * step - halfSize, wz = iz * step - halfSize;
      const current = gridHeight(ix, iz);
      const distance = Math.hypot(wx - x, wz - z);
      if (ix <= 0 || iz <= 0 || ix >= divisions || iz >= divisions || distance >= radius ||
        isBuildingFootprintProtected(wx, wz, 0.35)) return current;
      const delta = params.profile?.(wx, wz, current) ?? deltaY * (1 - smoothstep(inner, radius, distance));
      if (!Number.isFinite(delta)) return current;
      const baseline = baseGridHeight(ix, iz);
      const candidate = THREE.MathUtils.clamp(current + delta, Math.max(-4.5, baseline - 5.5), Math.min(44, baseline + 7.5));
      return Math.abs(candidate - current) > 0.002 ? candidate : current;
    };
    const blocker = params.safetyCollider
      ? this.terrainChangeBlocker(physics, x, z, radius, params.safetyCollider, heightAfter)
      : undefined;
    const error = blocker ?? params.validatePreCommit?.((px, pz) =>
      sampleTerrainHeight(px, pz, heightAfter) - getTerrainHeight(px, pz));
    if (error) return { ok: false, reason: error, revision: this.editRevision, editedSamples: 0, chunksUpdated: 0 };

    const minIx = Math.max(1, Math.floor((x - radius + halfSize) / step));
    const maxIx = Math.min(divisions - 1, Math.ceil((x + radius + halfSize) / step));
    const minIz = Math.max(1, Math.floor((z - radius + halfSize) / step));
    const maxIz = Math.min(divisions - 1, Math.ceil((z + radius + halfSize) / step));
    if (maxIx < minIx || maxIz < minIz) {
      return { ok: false, reason: 'Outside valley bounds', revision: this.editRevision, editedSamples: 0, chunksUpdated: 0 };
    }

    const w = maxIx - minIx + 1;
    const h = maxIz - minIz + 1;
    const prevHeights = new Float32Array(w * h);
    const nextHeights = new Float32Array(w * h);
    let editedSamples = 0;
    let cut = 0;
    for (let iz = minIz; iz <= maxIz; iz++) {
      for (let ix = minIx; ix <= maxIx; ix++) {
        const pIdx = (iz - minIz) * w + (ix - minIx);
        const current = gridHeight(ix, iz);
        const proposed = heightAfter(ix, iz);
        prevHeights[pIdx] = current;
        nextHeights[pIdx] = proposed;
        cut += Math.max(0, current - proposed) * step * step;
      }
    }

    const volume = params.extractVolume;
    if (volume !== undefined && (volume <= 0 || cut + 0.002 < volume)) {
      return { ok: false, reason: 'There is too little editable ground to form this shape',
        revision: this.editRevision, editedSamples: 0, chunksUpdated: 0 };
    }
    const fraction = volume === undefined ? 1 : Math.min(1, volume / cut);
    for (let iz = minIz; iz <= maxIz; iz++) {
      for (let ix = minIx; ix <= maxIx; ix++) {
        const pIdx = (iz - minIz) * w + (ix - minIx);
        const before = prevHeights[pIdx];
        const after = before + (nextHeights[pIdx] - before) * fraction;
        nextHeights[pIdx] = after;
        if (after === before) continue;
        heights[iz * stride + ix] = after;
        editedSamples++;
      }
    }

    if (editedSamples === 0) {
      return { ok: false, reason: 'No editable ground in range', revision: this.editRevision, editedSamples: 0, chunksUpdated: 0 };
    }

    this.editRevision++;
    if (this.editPatches.length >= 512) this.editPatches.shift();
    this.editPatches.push({ revision: this.editRevision, minIx, maxIx, minIz, maxIz, prevHeights, nextHeights });

    const chunksPerSide = Math.round(CONFIG.world.size / chunkSize);
    const minCx = Math.max(0, Math.floor((minIx - 1) / subdivisions));
    const maxCx = Math.min(chunksPerSide - 1, Math.floor(maxIx / subdivisions));
    const minCz = Math.max(0, Math.floor((minIz - 1) / subdivisions));
    const maxCz = Math.min(chunksPerSide - 1, Math.floor(maxIz / subdivisions));

    let chunksUpdated = 0;
    for (let cz = minCz; cz <= maxCz; cz++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const idx = cz * chunksPerSide + cx;
        const chunk = this.chunks[idx];
        if (!chunk) continue;
        this.modifiedChunks.add(idx);
        this.rebuildChunk(chunk, physics);
        chunksUpdated++;
      }
    }

    // Lift or wake dynamic props overlapping the edited patch so they don't sink beneath raised soil
    for (const ent of physics.movableEntities) {
      if (ent.isFixed || !ent.body.isDynamic()) continue;
      if (Math.hypot(ent.currPos.x - x, ent.currPos.z - z) > radius + 1.8) continue;
      ent.body.wakeUp();
      const groundH = getTerrainHeight(ent.currPos.x, ent.currPos.z);
      const halfY = Math.max(0.15, (ent.assembly.max.y - ent.assembly.min.y) * 0.45);
      if (!params.safetyCollider && ent.currPos.y - halfY < groundH) {
        const liftedY = groundH + halfY + 0.05;
        ent.body.setTranslation({ x: ent.currPos.x, y: liftedY, z: ent.currPos.z }, true);
        ent.currPos.y = liftedY;
        ent.prevPos.y = liftedY;
        physics.syncEntityInterpolation(ent);
      }
    }

    physics.refreshSceneQueries();
    return { ok: true, revision: this.editRevision, editedSamples, chunksUpdated };
  }

  public resetTerrain(physics: PhysicsRegistry): void {
    if (this.modifiedChunks.size === 0) return;
    heights.set(baseHeights);
    for (const chunkIdx of this.modifiedChunks) {
      const chunk = this.chunks[chunkIdx];
      if (chunk) this.rebuildChunk(chunk, physics);
    }
    this.modifiedChunks.clear();
    this.editPatches.length = 0;
    this.editRevision = 0;
    physics.refreshSceneQueries();
  }

  public captureCheckpoint() {
    return {
      heights: heights.slice(), revision: this.editRevision,
      chunks: [...this.modifiedChunks], patches: this.editPatches.slice(),
    };
  }

  public restoreCheckpoint(physics: PhysicsRegistry, snapshot: ReturnType<TerrainSystem['captureCheckpoint']>): void {
    if (snapshot.revision === this.editRevision) return;
    const affected = new Set([...this.modifiedChunks, ...snapshot.chunks]);
    heights.set(snapshot.heights);
    this.modifiedChunks = new Set(snapshot.chunks);
    this.editPatches = snapshot.patches.slice();
    this.editRevision = snapshot.revision;
    for (const index of affected) {
      const chunk = this.chunks[index];
      if (chunk) this.rebuildChunk(chunk, physics);
    }
    physics.refreshSceneQueries();
  }

  public hasDirtySamplesInRadius(x: number, z: number, radius: number): boolean {
    const minIx = Math.max(1, Math.floor((x - radius + halfSize) / step));
    const maxIx = Math.min(divisions - 1, Math.ceil((x + radius + halfSize) / step));
    const minIz = Math.max(1, Math.floor((z - radius + halfSize) / step));
    const maxIz = Math.min(divisions - 1, Math.ceil((z + radius + halfSize) / step));
    for (let iz = minIz; iz <= maxIz; iz++) {
      const wz = iz * step - halfSize;
      for (let ix = minIx; ix <= maxIx; ix++) {
        const wx = ix * step - halfSize;
        if (Math.hypot(wx - x, wz - z) > radius) continue;
        const idx = iz * stride + ix;
        if (Math.abs(heights[idx] - baseHeights[idx]) > 0.015) return true;
      }
    }
    return false;
  }

  public terrainRepairBlocker(physics: PhysicsRegistry, x: number, z: number, radius: number,
    playerCollider: RAPIER.Collider): string | undefined {
    const heightAfter = (gx: number, gz: number) => {
      const wx = gx * step - halfSize, wz = gz * step - halfSize;
      const before = gridHeight(gx, gz);
      const baseline = baseGridHeight(gx, gz);
      return gx > 0 && gx < divisions && gz > 0 && gz < divisions &&
        Math.hypot(wx - x, wz - z) <= radius && Math.abs(baseline - before) > 0.005 ? baseline : before;
    };
    return this.terrainChangeBlocker(physics, x, z, radius, playerCollider, heightAfter);
  }

  public dirtyRepairCenters(radius: number): { x: number; z: number }[] {
    const cells = new Map<string, { x: number; z: number }>();
    const spacing = radius * 1.35;
    for (const id of this.modifiedChunks) {
      const chunk = this.chunks[id];
      if (!chunk) continue;
      for (let dz = 0; dz <= subdivisions; dz++) {
        const z = chunk.minZ + dz * step;
        const gz = Math.round((z + halfSize) / step);
        for (let dx = 0; dx <= subdivisions; dx++) {
          const x = chunk.minX + dx * step;
          const gx = Math.round((x + halfSize) / step);
          if (Math.abs(gridHeight(gx, gz) - baseGridHeight(gx, gz)) <= 0.015) continue;
          const ix = Math.round(x / spacing), iz = Math.round(z / spacing);
          cells.set(ix + ':' + iz, { x: ix * spacing, z: iz * spacing });
        }
      }
    }
    return Array.from(cells.values());
  }

  private terrainChangeBlocker(physics: PhysicsRegistry, x: number, z: number, radius: number,
    playerCollider: RAPIER.Collider, heightAfter: (ix: number, iz: number) => number): string | undefined {
    const minIx = Math.max(0, Math.floor((x - radius + halfSize) / step) - 1);
    const maxIx = Math.min(divisions - 1, Math.ceil((x + radius + halfSize) / step));
    const minIz = Math.max(0, Math.floor((z - radius + halfSize) / step) - 1);
    const maxIz = Math.min(divisions - 1, Math.ceil((z + radius + halfSize) / step));
    const vertices: number[] = [];
    const indices: number[] = [];
    for (let iz = minIz; iz <= maxIz; iz++) {
      for (let ix = minIx; ix <= maxIx; ix++) {
        const corners = [[ix, iz], [ix, iz + 1], [ix + 1, iz], [ix + 1, iz + 1]].map(([gx, gz]) => {
          const wx = gx * step - halfSize, wz = gz * step - halfSize;
          const before = gridHeight(gx, gz);
          return { wx, wz, before, after: heightAfter(gx, gz) };
        });
        for (const tri of [[0, 1, 2], [1, 3, 2]]) {
          const samples = tri.map((i) => corners[i]);
          if (!samples.some((v) => v.after > v.before + 0.005)) continue;
          for (const v of samples) {
            indices.push(vertices.length / 3);
            vertices.push(v.wx, v.after, v.wz);
          }
        }
      }
    }
    if (!indices.length) return undefined;
    const shape = new RAPIER.TriMesh(new Float32Array(vertices), new Uint32Array(indices));
    const origin = { x: 0, y: 0, z: 0 };
    const rotation = { x: 0, y: 0, z: 0, w: 1 };
    let blocker: string | undefined;
    physics.world.intersectionsWithShape(origin, rotation, shape, (collider) => {
      const entity = physics.getEntityByCollider(collider);
      const player = collider.handle === playerCollider.handle;
      if (!entity && !player) return true;
      const contact = collider.contactShape(shape, origin, rotation, 0);
      if (contact && contact.distance >= -0.025) return true;
      blocker = player ? 'Step clear of the proposed terrain' : 'Move objects clear of the proposed terrain';
      return false;
    }, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS);

    // A collider completely under the proposed surface may not intersect its triangles.
    if (!blocker) {
      const underSurface = (collider: RAPIER.Collider): boolean => {
        const p = collider.translation();
        if (Math.hypot(p.x - x, p.z - z) > radius + step * 2) return false;
        const after = sampleTerrainHeight(p.x, p.z, heightAfter);
        return after > getTerrainHeight(p.x, p.z) + 0.005 && after > p.y + 0.025;
      };
      if (underSurface(playerCollider)) return 'Step clear of the proposed terrain';
      for (const entity of physics.entities.values()) {
        if (entity.colliders.some(underSurface)) return 'Move objects clear of the proposed terrain';
      }
    }
    return blocker;
  }

  public restorePatchToBaseline(
    physics: PhysicsRegistry,
    params: { x: number; z: number; radius: number; validatePreCommit?: (deltaAt: (px: number, pz: number) => number) => string | null }
  ): TerrainEditResult {
    const { x, z, radius } = params;
    const minIx = Math.max(1, Math.floor((x - radius + halfSize) / step));
    const maxIx = Math.min(divisions - 1, Math.ceil((x + radius + halfSize) / step));
    const minIz = Math.max(1, Math.floor((z - radius + halfSize) / step));
    const maxIz = Math.min(divisions - 1, Math.ceil((z + radius + halfSize) / step));
    if (maxIx < minIx || maxIz < minIz) {
      return { ok: false, reason: 'Outside valley bounds', revision: this.editRevision, editedSamples: 0, chunksUpdated: 0 };
    }

    if (params.validatePreCommit) {
      const err = params.validatePreCommit((px, pz) => {
        if (Math.hypot(px - x, pz - z) > radius) return 0;
        const gx = THREE.MathUtils.clamp((px + halfSize) / step, 0, divisions);
        const gz = THREE.MathUtils.clamp((pz + halfSize) / step, 0, divisions);
        const idx = Math.round(gz) * stride + Math.round(gx);
        return baseHeights[idx] - heights[idx];
      });
      if (err) return { ok: false, reason: err, revision: this.editRevision, editedSamples: 0, chunksUpdated: 0 };
    }

    const w = maxIx - minIx + 1;
    const h = maxIz - minIz + 1;
    const prevHeights = new Float32Array(w * h);
    const nextHeights = new Float32Array(w * h);
    let editedSamples = 0;

    for (let iz = minIz; iz <= maxIz; iz++) {
      const wz = iz * step - halfSize;
      for (let ix = minIx; ix <= maxIx; ix++) {
        const wx = ix * step - halfSize;
        const idx = iz * stride + ix;
        const pIdx = (iz - minIz) * w + (ix - minIx);
        const curH = heights[idx];
        const baseH = baseHeights[idx];
        prevHeights[pIdx] = curH;
        nextHeights[pIdx] = curH;
        if (Math.hypot(wx - x, wz - z) <= radius && Math.abs(baseH - curH) > 0.005) {
          heights[idx] = baseH;
          nextHeights[pIdx] = baseH;
          editedSamples++;
        }
      }
    }

    if (editedSamples === 0) {
      return { ok: false, reason: 'Terrain already at baseline', revision: this.editRevision, editedSamples: 0, chunksUpdated: 0 };
    }

    this.editRevision++;
    if (this.editPatches.length >= 512) this.editPatches.shift();
    this.editPatches.push({ revision: this.editRevision, minIx, maxIx, minIz, maxIz, prevHeights, nextHeights });

    const chunksPerSide = Math.round(CONFIG.world.size / chunkSize);
    const minCx = Math.max(0, Math.floor((minIx - 1) / subdivisions));
    const maxCx = Math.min(chunksPerSide - 1, Math.floor(maxIx / subdivisions));
    const minCz = Math.max(0, Math.floor((minIz - 1) / subdivisions));
    const maxCz = Math.min(chunksPerSide - 1, Math.floor(maxIz / subdivisions));

    let chunksUpdated = 0;
    for (let cz = minCz; cz <= maxCz; cz++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const idx = cz * chunksPerSide + cx;
        const chunk = this.chunks[idx];
        if (!chunk) continue;
        this.modifiedChunks.add(idx);
        this.rebuildChunk(chunk, physics);
        chunksUpdated++;
      }
    }

    for (const ent of physics.movableEntities) {
      if (ent.body.isDynamic() && Math.hypot(ent.currPos.x - x, ent.currPos.z - z) <= radius + 1.8) ent.body.wakeUp();
    }

    physics.refreshSceneQueries();
    return { ok: true, revision: this.editRevision, editedSamples, chunksUpdated };
  }

  public restoreToRevision(physics: PhysicsRegistry, targetRevision: number): boolean {
    if (targetRevision === this.editRevision) return true;
    if (targetRevision > this.editRevision) return false;
    if (targetRevision === 0) {
      heights.set(baseHeights);
      for (const chunkIdx of this.modifiedChunks) {
        const chunk = this.chunks[chunkIdx];
        if (chunk) this.rebuildChunk(chunk, physics);
      }
      this.modifiedChunks.clear();
      this.editPatches.length = 0;
      this.editRevision = 0;
      physics.refreshSceneQueries();
      return true;
    }
    const oldestPrevRev = this.editPatches.length > 0 ? this.editPatches[0].revision - 1 : this.editRevision;
    if (targetRevision < oldestPrevRev) return false;

    const chunksPerSide = Math.round(CONFIG.world.size / chunkSize);
    const dirtyChunks = new Set<number>();

    while (this.editPatches.length > 0 && this.editPatches[this.editPatches.length - 1].revision > targetRevision) {
      const patch = this.editPatches.pop()!;
      const w = patch.maxIx - patch.minIx + 1;
      for (let iz = patch.minIz; iz <= patch.maxIz; iz++) {
        for (let ix = patch.minIx; ix <= patch.maxIx; ix++) {
          const idx = iz * stride + ix;
          const pIdx = (iz - patch.minIz) * w + (ix - patch.minIx);
          heights[idx] = patch.prevHeights[pIdx];
        }
      }
      const minCx = Math.max(0, Math.floor((patch.minIx - 1) / subdivisions));
      const maxCx = Math.min(chunksPerSide - 1, Math.floor(patch.maxIx / subdivisions));
      const minCz = Math.max(0, Math.floor((patch.minIz - 1) / subdivisions));
      const maxCz = Math.min(chunksPerSide - 1, Math.floor(patch.maxIz / subdivisions));
      for (let cz = minCz; cz <= maxCz; cz++) {
        for (let cx = minCx; cx <= maxCx; cx++) {
          dirtyChunks.add(cz * chunksPerSide + cx);
        }
      }
    }

    this.editRevision = targetRevision;
    for (const idx of dirtyChunks) {
      const chunk = this.chunks[idx];
      if (chunk) {
        this.modifiedChunks.add(idx);
        this.rebuildChunk(chunk, physics);
      }
    }
    physics.refreshSceneQueries();
    return true;
  }
}
