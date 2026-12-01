import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import type { BreakwaterDistrict } from './breakwaterDistrict';
import { laySidewalk } from './districtArchitecture';
import { MaterialId } from './materials';
import { prepareVisualAssemblyFromObject } from './meshSlicer';
import type { PhysicsRegistry } from './physics';
import { getTerrainHeight } from './terrain';

const COURT = { x: -42, z: -13.5, width: 15.6, depth: 14.4, hoopZ: -18.65 };
const QUAY = { x: 39.95, z: 13, floor: 2.44 };
const CONCRETE = 0xb3b0a1;
const STEEL = 0x395c67;
const TIMBER = 0x926d4f;
const RIM = 0xcb6b43;
const BALL_RADIUS = .122;
const UP = new THREE.Vector3(0, 1, 0);

function courtFloor(): number {
  return getTerrainHeight(COURT.x, COURT.z) + .145;
}

export function buildPublicSpaces(district: BreakwaterDistrict): void {
  const floor = courtFloor();
  district.solidBox([COURT.width + .64, .18, COURT.depth + .64], COURT.x, floor - .09, COURT.z, CONCRETE);
  district.solidBox([COURT.width, .045, COURT.depth], COURT.x, floor - .0115, COURT.z, 0x396f78);
  district.solidBox([4.5, .12, 5.1], -42, getTerrainHeight(-42, -4.13) + .035, -4.13, CONCRETE);
  laySidewalk(district, -50.5, -16.5, -1.4, false, Math.PI);
  district.scenic('cityCrosswalk', [2.65, .006, 10.1], -42, 5, 0, getTerrainHeight(-42, 5) + .025);
  courtMarkings(district, floor + .021);
  district.roadsideSign('SIGNAL PARK', 'HALF COURT / PUBLIC GARDENS', -37.4,
    getTerrainHeight(-37.4, -3.8) + 1.9, -3.8, 3.6);

  district.scenic('cityCrosswalk', [2.55, .006, 7.2], 30, 13, Math.PI / 2, getTerrainHeight(30, 13) + .026);
  district.solidBox([2.6, .16, 2.65], 31.23, QUAY.floor - .15, 13, CONCRETE);
}

function courtMarkings(district: BreakwaterDistrict, y: number): void {
  const vertices: number[] = [];
  const strip = (x0: number, z0: number, x1: number, z1: number): void => {
    const length = Math.hypot(x1 - x0, z1 - z0);
    const rx = (z1 - z0) / length * .033;
    const rz = (x0 - x1) / length * .033;
    vertices.push(x0 + rx, y, z0 + rz, x1 + rx, y, z1 + rz, x0 - rx, y, z0 - rz,
      x1 + rx, y, z1 + rz, x1 - rx, y, z1 - rz, x0 - rx, y, z0 - rz);
  };
  const outline = (x0: number, z0: number, x1: number, z1: number): void => {
    strip(x0, z0, x1, z0);
    strip(x1, z0, x1, z1);
    strip(x1, z1, x0, z1);
    strip(x0, z1, x0, z0);
  };
  const arc = (z: number, radius: number, start: number, end: number): void => {
    for (let i = 0; i < 32; i++) {
      const a = THREE.MathUtils.lerp(start, end, i / 32);
      const b = THREE.MathUtils.lerp(start, end, (i + 1) / 32);
      strip(COURT.x + radius * Math.cos(a), z + radius * Math.sin(a),
        COURT.x + radius * Math.cos(b), z + radius * Math.sin(b));
    }
  };
  outline(COURT.x - 7.50, -20.3, COURT.x + 7.50, -6.68);
  outline(COURT.x - 2.38, -20.3, COURT.x + 2.38, -14.57);
  arc(-14.57, 1.79, 0, Math.PI * 2);
  arc(COURT.hoopZ, 6.58, 0, Math.PI);
  strip(COURT.x - 6.58, COURT.hoopZ, COURT.x - 6.58, -20.3);
  strip(COURT.x + 6.58, COURT.hoopZ, COURT.x + 6.58, -20.3);
  arc(-6.68, 1.63, Math.PI, Math.PI * 2);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geometry.computeVertexNormals();
  district.addGroundDetail(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
    color: 0xe4dcb9, roughness: .88, side: THREE.DoubleSide,
  })));
}

export function furnishPublicSpaces(district: BreakwaterDistrict, physics: PhysicsRegistry): void {
  spawnCourt(district, physics);
  spawnQuay(district, physics);
  for (const [x, z, h] of [[-48.5, -4.75, 5.5], [-36.5, -2.95, 4.75]]) {
    const ground = getTerrainHeight(x, z);
    district.part('Signal Park planter', [1.85, .47, 1.58], x, ground + .24, z, CONCRETE,
      'concrete', true, undefined, 'citySidewalkPlanter');
    district.part('Signal Park tree', [h * .7, h, h * .72], x, ground + .45 + h / 2, z, 0x587551,
      'wood', true, undefined, 'tree', x * .26);
  }
  for (const [x, z, yaw] of [[-45.5, -5.1, 0], [-38.7, -5.1, 0], [-50.35, -12.9, Math.PI / 2]]) {
    district.part('Court bench', [1.9, .89, .64], x, getTerrainHeight(x, z) + .46, z,
      TIMBER, 'wood', false, undefined, 'bench', yaw);
  }
}

let rimModel: THREE.Group | undefined;
let ballModel: THREE.Mesh | undefined;

function spawnCourt(district: BreakwaterDistrict, physics: PhysicsRegistry): void {
  const floor = courtFloor() + .011;
  const postZ = -20.43;
  const anchor = 'signal-court.anchor';
  const post = 'signal-court.post';
  const board = 'signal-court.board';
  const hoop = 'signal-court.rim';
  physics.registerSupportNode(anchor, true);
  physics.registerSupportNode(post, false, [[anchor]]);
  physics.registerSupportNode(board, false, [[post]]);
  physics.registerSupportNode(hoop, false, [[board]]);
  district.part('Court footing', [.53, .21, .49], COURT.x, floor + .105, postZ, CONCRETE, 'concrete', true, anchor);
  district.compoundPart('Basketball stanchion', new THREE.Vector3(COURT.x, floor, postZ), [
    { size: [.13, 3.27, .14], offset: new THREE.Vector3(0, 1.837, 0) },
    { size: [.11, .13, 1.37], offset: new THREE.Vector3(0, 3.38, .64) },
    { size: [.085, 1.01, .09], offset: new THREE.Vector3(0, 3.01, .47),
      rotation: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), .92) },
  ], STEEL, 'metal', post);
  const back = district.part('Basketball backboard', [1.82, 1.05, .083], COURT.x, floor + 3.39, COURT.hoopZ - .46,
    0xdad8c9, 'concrete', true, board);
  if (back) {
    const outline = new THREE.Group();
    const material = new THREE.MeshStandardMaterial({ color: RIM });
    const horizontal = new THREE.BoxGeometry(.592, .028, .006);
    const vertical = new THREE.BoxGeometry(.028, .432, .006);
    for (const y of [-.328, .132]) {
      const mark = new THREE.Mesh(horizontal, material);
      mark.position.set(0, y, .043);
      outline.add(mark);
    }
    for (const x of [-.282, .282]) {
      const mark = new THREE.Mesh(vertical, material);
      mark.position.set(x, -.098, .043);
      outline.add(mark);
    }
    physics.attachDecorToEntity(back, outline);
    horizontal.dispose();
    vertical.dispose();
  }

  rimModel ??= buildRimModel();
  const rimColliders = [];
  const segments = 12;
  const radius = .244;
  for (let i = 0; i < segments; i++) {
    const start = i * 2 * Math.PI / segments;
    const end = (i + 1) * 2 * Math.PI / segments;
    const a = new THREE.Vector3(radius * Math.cos(start), 0, radius * Math.sin(start));
    const b = new THREE.Vector3(radius * Math.cos(end), 0, radius * Math.sin(end));
    const delta = b.clone().sub(a);
    const rotation = new THREE.Quaternion().setFromUnitVectors(UP, delta.clone().normalize());
    rimColliders.push(RAPIER.ColliderDesc.capsule(delta.length() / 2, .017)
      .setTranslation((a.x + b.x) / 2, 0, (a.z + b.z) / 2).setRotation(rotation)
      .setFriction(.65).setRestitution(.28));
  }
  rimColliders.push(RAPIER.ColliderDesc.cuboid(.071, .018, .097).setTranslation(0, 0, -.345));
  const { assembly } = prepareVisualAssemblyFromObject(rimModel, 'metal', 1, false, 'bounds_center');
  // The back bracket shifts the aggregate mesh bounds relative to the actual ring.
  const center = new THREE.Box3().setFromObject(rimModel).getCenter(new THREE.Vector3());
  for (const collider of rimColliders) collider.translation.z -= center.z;
  const rim = physics.spawnVisualSliceable(assembly, 'metal',
    new THREE.Vector3(COURT.x, floor + 3.05, COURT.hoopZ + center.z), new THREE.Quaternion(),
    undefined, undefined, false, true, hoop, rimColliders, 'Basketball rim');
  if (rim) physics.markAuthored(rim, 'breakwater', MaterialId.METAL);

  ballModel ??= buildBallModel();
  const ball = physics.spawnVisualSliceable(prepareVisualAssemblyFromObject(ballModel, 'wood').assembly, 'wood',
    new THREE.Vector3(COURT.x - 1.65, floor + .24, -9.6), new THREE.Quaternion(),
    undefined, undefined, false, false, undefined, [
      RAPIER.ColliderDesc.ball(BALL_RADIUS).setMass(.60).setFriction(.72).setRestitution(.79)
        .setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Max)
        .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS),
    ], 'Basketball');
  if (ball) {
    physics.markAuthored(ball, 'breakwater', MaterialId.WOOD);
    ball.body.enableCcd(true);
  }
}

function buildRimModel(): THREE.Group {
  const model = new THREE.Group();
  const material = new THREE.MeshStandardMaterial({ color: RIM, roughness: .47, metalness: .22 });
  const ring = new THREE.Mesh(new THREE.TorusGeometry(.244, .017, 8, 40), material);
  ring.rotation.x = -Math.PI / 2;
  const bracket = new THREE.Mesh(new THREE.BoxGeometry(.142, .036, .194), material);
  bracket.position.z = -.345;
  model.add(ring, bracket);
  return model;
}

function buildBallModel(): THREE.Mesh {
  const geometry = new THREE.SphereGeometry(BALL_RADIUS, 40, 28);
  const tinted = [];
  const orange = new THREE.Color(0xd77b37);
  const seam = new THREE.Color(0x503226);
  const position = geometry.getAttribute('position');
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i) / BALL_RADIUS;
    const y = position.getY(i) / BALL_RADIUS;
    const z = position.getZ(i) / BALL_RADIUS;
    const bands = Math.min(Math.abs(y), Math.abs(x), Math.abs(z + .41 * (x * x - y * y)));
    const color = bands < .047 ? seam : orange;
    tinted.push(color.r, color.g, color.b);
  }
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(tinted, 3));
  return new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .83 }));
}

function spawnQuay(district: BreakwaterDistrict, physics: PhysicsRegistry): void {
  const deck = 'east-quay.lookout';
  const guard = deck + '.guard';
  const supports = [];
  for (const side of [-1, 1]) {
    const z = QUAY.z + side * 3.10;
    const x = 40.72;
    const id = deck + '.pier.' + side;
    const bed = getTerrainHeight(x, z);
    const top = QUAY.floor - .20;
    physics.registerSupportNode(id, true);
    district.part('East Quay lookout pier', [.94, top - bed, 1.06], x, (top + bed) / 2, z,
      CONCRETE, 'concrete', true, id);
    supports.push(id);
  }
  physics.registerSupportNode(deck, false, [supports]);
  physics.registerSupportNode(guard, false, [[deck]]);
  physics.tagPhaseDeck(district.part('East Quay lookout deck', [6, .20, 9.3], QUAY.x, QUAY.floor - .10, QUAY.z,
    CONCRETE, 'concrete', true, deck, 'cityFloor'));
  for (const offset of [-3.07, 0, 3.07]) {
    district.part('East Quay lookout guard', [3.08, .93, .16], 42.85, QUAY.floor + .465, QUAY.z + offset,
      STEEL, 'metal', true, guard, 'cityQuayGuard', Math.PI / 2);
  }
  for (const side of [-1, 1]) {
    district.part('East Quay flank guard', [5.83, .93, .16], QUAY.x - .065, QUAY.floor + .465, QUAY.z + side * 4.57,
      STEEL, 'metal', true, guard, 'cityQuayGuard');
    district.part('East Quay lookout bench', [1.78, .89, .64], 41.82, QUAY.floor + .455, QUAY.z + side * 2.9,
      TIMBER, 'wood', false, undefined, 'bench', -Math.PI / 2);
  }
  const canopy = deck + '.canopy';
  const canopyPosts = [-1, 1].map((side) => {
    const id = canopy + '.post.' + side;
    physics.registerSupportNode(id, false, [[deck]]);
    district.part('Lookout canopy post', [.16, 2.68, .16], 42.2, QUAY.floor + 1.34, 10.1 + side * 1.38,
      STEEL, 'metal', true, id);
    return id;
  });
  physics.registerSupportNode(canopy, false, [canopyPosts]);
  const slats = Array.from({ length: 8 }, (_, i) => ({
    size: [3.48, .096, .16] as const,
    offset: new THREE.Vector3(0, .094, (i - 3.5) * .43),
  }));
  const joists = [-1, 1].map((side) => ({
    size: [.16, .17, 3.25] as const,
    offset: new THREE.Vector3(side * 1.52, -.007, 0),
  }));
  district.compoundPart('East Quay slatted canopy', new THREE.Vector3(40.68, QUAY.floor + 2.76, 10.1),
    [...slats, ...joists], TIMBER, 'wood', canopy);
  for (const z of [-31, -19, -7, 5, 20, 29]) {
    district.part('East Quay bollard', [.25, 1.02, .25], 36.54, QUAY.floor + .51, z,
      STEEL, 'metal', true, undefined, 'cityBollard');
  }
  for (const z of [7.1, 19.65]) {
    const planter = 'east-quay.planter.' + z;
    const shrub = planter + '.shrub';
    physics.registerSupportNode(planter, true);
    physics.registerSupportNode(shrub, false, [[planter]]);
    district.part('East Quay planter', [1.25, .44, 1.55], 36.04, QUAY.floor + .22, z,
      CONCRETE, 'concrete', true, planter, 'citySidewalkPlanter', Math.PI / 2);
    district.part('East Quay shrub', [.98, .71, 1.12], 36.04, QUAY.floor + .76, z,
      0x51764d, 'wood', true, shrub, 'shrub', z);
  }
}
