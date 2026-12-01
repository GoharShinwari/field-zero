import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { PhysicsRegistry } from './physics';
import { getPathWeight, getTerrainHeight, waterAt } from './terrain';
import { FIELD_PLOTS, RIVER_PATH, VALLEY } from './worldLayout';

export function buildRidgeCave(group: THREE.Group, physics: PhysicsRegistry): void {
  const { entrance: [x, z], length, floor } = VALLEY.cave;
  // Stations describe the inside of the cave and the outside of the same rock shell.
  const stations = [
    [0, 0, 1.85, 3.6, 4.8, 6.7], [3, -.15, 2, 3.7, 6.4, 8.3],
    [6, -.8, 3, 4.65, 7.9, 9.4], [9, -.8, 3.2, 4.8, 8.5, 10.8],
    [12, -.3, 1.9, 3.55, 8.8, 10.8], [16, .7, 3.3, 4.7, 9, 11.1],
    [20, .3, 3.5, 4.75, 8, 10.2], [length, 0, 2.8, 3.9, 6, 8.3],
  ];
  const section = [[-1,-.55],[-1,.48],[-.64,.92],[.06,1],[.63,.86],[1,.51],[1,-.55]];
  const rings = (outer: boolean) => stations.map(([d, shift, iw, ih, ow, oh], row) =>
    section.map(([u, v], col) => new THREE.Vector3(
      x + shift + u * (outer ? ow : iw) + Math.sin(row * 7.9 + col * 2.7) * (outer ? .63 : .14),
      floor + (v < 0 ? (outer ? -5.5 : -1.35) : v * (outer ? oh : ih))
        + Math.sin(col * 8.1 + row * 2.7) * (outer ? .62 : .18), z - d
    )));
  const inner = rings(false), outer = rings(true);
  const vertices: number[] = [], colors: number[] = [];
  const stone = new THREE.Color();
  const face = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, inside: boolean) => {
    const mid = (a.y + b.y + c.y) / 3;
    stone.setHex(inside ? 0x857765 : 0xa4967a).multiplyScalar(.82 + Math.sin(mid * 1.81 + a.x * .15) * .16);
    for (const p of [a, b, c]) {
      vertices.push(p.x, p.y, p.z);
      colors.push(stone.r, stone.g, stone.b);
    }
  };
  const panel = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, inside: boolean) => {
    face(a, b, c, inside);
    face(a, c, d, inside);
  };
  for (let row = 1; row < stations.length; row++) {
    for (let j = 1; j < section.length; j++) {
      panel(inner[row - 1][j], inner[row - 1][j - 1], inner[row][j - 1], inner[row][j], true);
      panel(outer[row - 1][j - 1], outer[row - 1][j], outer[row][j], outer[row][j - 1], false);
    }
  }
  for (let j = 1; j < section.length; j++) {
    panel(outer[0][j], outer[0][j - 1], inner[0][j - 1], inner[0][j], false);
    const last = stations.length - 1;
    panel(outer[last][j - 1], outer[last][j], inner[last][j], inner[last][j - 1], false);
    face(inner[last][j - 1], inner[last][j], new THREE.Vector3(x, floor - 1.4, z - length - .6), true);
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geom.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geom.computeVertexNormals();
  const mesh = new THREE.Mesh(geom, new THREE.MeshStandardMaterial({
    vertexColors: true, side: THREE.DoubleSide, roughness: 1,
  }));
  mesh.name = 'North Ridge cave';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);
  const collider = physics.world.createCollider(RAPIER.ColliderDesc.trimesh(
    new Float32Array(vertices), Uint32Array.from({ length: vertices.length / 3 }, (_, i) => i)
  ).setFriction(.9));
  physics.tagPhaseSurface(physics.protectCollider(collider, 'Protected cave shell'), false, mesh);
  // A fully enclosed capsule can miss the boundary triangles. Test the rock
  // volume as well so relocation still distinguishes a chamber from solid stone.
  const ray = new THREE.Raycaster();
  const hits: THREE.Intersection[] = [];
  const across = new THREE.Vector3(1, .00017, -.00023).normalize();
  mesh.updateWorldMatrix(true, false);
  physics.tagSolidVolume(collider, (point) => {
    if (point.z > z || point.z < z - length - .62 || Math.abs(point.x - x) > 11 ||
        point.y < floor - 1.2 || point.y > floor + 12.5) return false;
    ray.ray.origin.set(point.x, point.y, point.z);
    ray.ray.direction.copy(across);
    hits.length = 0;
    ray.intersectObject(mesh, false, hits);
    let count = 0, last = -.1;
    for (const { distance } of hits) {
      if (distance - last < .001) continue;
      count++;
      last = distance;
    }
    return count % 2 === 1;
  });
  const lampMat = new THREE.MeshStandardMaterial({ color: 0xeabc72, emissive: 0xffa64b, emissiveIntensity: .75 });
  for (const [lx, lz] of [[x - 1.45, z - 2.7], [x + 2.25, z - 17]]) {
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(.17, .25, .17), lampMat);
    lamp.position.set(lx, floor + 1.8, lz);
    const light = new THREE.PointLight(0xffba78, 14, 10, 2);
    light.position.copy(lamp.position);
    group.add(lamp, light);
  }
}

export function plantBanksAndFields(group: THREE.Group): void {
  const tuft = new THREE.BufferGeometry();
  const vertices: number[] = [];
  for (let i = 0; i < 5; i++) {
    const a = i * 2.4, dx = Math.cos(a), dz = Math.sin(a);
    const h = .62 + Math.sin(i * 3) * .2;
    vertices.push(dx * .14 - .045, 0, dz * .14, dx * .14 + .045, 0, dz * .14,
      dx * .32, h, dz * .32);
  }
  tuft.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  tuft.computeVertexNormals();
  const matrix = new THREE.Object3D();
  const plant = (positions: [number, number, number][], color: number) => {
    const batch = new THREE.InstancedMesh(tuft,
      new THREE.MeshStandardMaterial({ color, side: THREE.DoubleSide, roughness: .95 }), positions.length);
    positions.forEach(([x, z, scale], i) => {
      matrix.position.set(x, getTerrainHeight(x, z) - .035, z);
      matrix.rotation.y = Math.sin(i * 79.7) * Math.PI;
      matrix.scale.set(scale * .87, scale, scale * .87);
      matrix.updateMatrix();
      batch.setMatrixAt(i, matrix.matrix);
    });
    batch.receiveShadow = true;
    group.add(batch);
  };
  for (const plot of FIELD_PLOTS) {
    if (plot.kind !== 'grain') continue;
    const crop: [number, number, number][] = [];
    for (let row = -plot.size[1] / 2 + 1; row < plot.size[1] / 2; row += 1.55) {
      for (let col = -plot.size[0] / 2 + 1; col < plot.size[0] / 2; col += .56) {
        const x = plot.center[0] + col, z = plot.center[1] + row + Math.sin(col * 2.23 + row) * .17;
        if (getPathWeight(x, z) < .2) crop.push([x, z, .72 + Math.sin(col * 4 + row * 6) * .24]);
      }
    }
    plant(crop, 0xbc984f);
  }
  const [cx, cz] = VALLEY.lake.center;
  const [rx, rz] = VALLEY.lake.radii;
  const reeds: [number, number, number][] = [];
  for (let i = 0; i < 340; i++) {
    const a = i * .081;
    const radius = .99 + Math.sin(i * 5.719) * .087;
    const x = cx + Math.cos(a) * rx * radius, z = cz + Math.sin(a) * rz * radius;
    const bed = getTerrainHeight(x, z), wet = waterAt(x, z);
    if (bed > 1.27 || (wet?.depth ?? 0) > .34 || getPathWeight(x, z) > .1) continue;
    reeds.push([x, z, 1.12 + Math.sin(i * 8.7) * .48]);
  }
  plant(reeds, 0x737c40);
  for (let i = 1; i < RIVER_PATH.length - 2; i++) {
    const [ax, az] = RIVER_PATH[i - 1], [bx, bz] = RIVER_PATH[i];
    const bank: [number, number, number][] = [];
    for (let j = 0; j < 71; j++) {
      const t = j / 70;
      const x = THREE.MathUtils.lerp(ax, bx, t) + (j % 2 ? 1 : -1) * (5.8 + Math.sin(j * 1.8) * 1.5);
      const z = THREE.MathUtils.lerp(az, bz, t);
      if (getPathWeight(x, z) < .06 && getTerrainHeight(x, z) < 1.35 && (waterAt(x, z)?.depth ?? 0) < .28) bank.push([x, z, .84]);
    }
    plant(bank, 0x798449);
  }
}
