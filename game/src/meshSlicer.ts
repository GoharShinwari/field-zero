import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { CONFIG, ImpactMaterial, PropMaterialKind } from './config';
import {
  getFractureInterior,
  getImpactMaterialId,
  getInteriorMaterialId,
  getKindFromMaterialId,
  getMaterialLibrary,
} from './materials';
import { ConvexPolyhedron, buildBufferGeometry } from './slicer';

export interface VisualComponent {
  material: THREE.Material;
  materialKind: PropMaterialKind;
  interiorMaterial: THREE.Material;
  cappable: boolean;
  isCapSurface: boolean;
  triCount: number;
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array | null;
  uv1s: Float32Array | null;
  colors: Float32Array | null;
  min: THREE.Vector3;
  max: THREE.Vector3;
}

export interface VisualAssembly {
  components: VisualComponent[];
  min: THREE.Vector3;
  max: THREE.Vector3;
  boundingRadius: number;
  volume: number;
  isTreeLike: boolean;
  impactMaterial?: ImpactMaterial;
}

export interface VisualSliceResult {
  positive: VisualAssembly;
  positiveCentroidOffset: THREE.Vector3;
  negative: VisualAssembly;
  negativeCentroidOffset: THREE.Vector3;
  capWorldPoints: THREE.Vector3[];
  seamWorldSegments: THREE.Vector3[];
}

export interface AssemblyIntersectionCheck {
  intersects: boolean;
  fullyWithinSegment: boolean;
  partialHit: boolean;
  worldPoints: THREE.Vector3[];
}

interface RawTriBucket {
  material: THREE.Material;
  materialKind: PropMaterialKind;
  interiorMaterial: THREE.Material;
  cappable: boolean;
  isCapSurface: boolean;
  positions: number[];
  normals: number[];
  uvs: number[] | null;
  uv1s: number[] | null;
  colors: number[] | null;
}

interface VertexSample {
  px: number;
  py: number;
  pz: number;
  nx: number;
  ny: number;
  nz: number;
  u: number;
  v: number;
  u1: number;
  v1: number;
  cr: number;
  cg: number;
  cb: number;
  ca: number;
  hasUv: boolean;
  hasUv1: boolean;
  hasColor: boolean;
}

const templateCache = new Map<string, VisualAssembly>();
const pristineTemplates = new WeakMap<VisualAssembly,VisualAssembly>();
const pristineMeshes = new WeakMap<VisualAssembly,THREE.Group>();
const pristineGeometries = new WeakSet<THREE.BufferGeometry>();
const pristineColliders = new WeakMap<VisualAssembly,RAPIER.ColliderDesc[]>();

const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _e1 = new THREE.Vector3();
const _e2 = new THREE.Vector3();
const _cross = new THREE.Vector3();
const _invQuat = new THREE.Quaternion();
const _localNormal = new THREE.Vector3();
const _planePoint = new THREE.Vector3();
const _tmpWorld = new THREE.Vector3();
const _proj = new THREE.Vector4();
const _normalMat = new THREE.Matrix3();

function inferKindFromMaterial(
  mat: THREE.Material,
  fallback: PropMaterialKind
): PropMaterialKind {
  const name = (mat.name || '').toLowerCase();
  if (name.includes('metal') || name.includes('iron')) return 'metal';
  if (name.includes('wood') || name.includes('furniture') || name.includes('bark')) {
    return 'wood';
  }
  if (name.includes('brick') || name.includes('rock') || name.includes('stone') || name.includes('plaster')) {
    return 'concrete';
  }
  return fallback;
}

function getInteriorMatForKind(kind: PropMaterialKind): THREE.Material {
  const lib = getMaterialLibrary();
  if (kind === 'wood') return lib.sliceable[3]; // WOOD_INTERIOR
  if (kind === 'metal') return lib.sliceable[5]; // METAL_INTERIOR
  return lib.sliceable[1]; // CONCRETE_INTERIOR
}

function isNonCappableMaterial(mat: THREE.Material): boolean {
  const name = (mat.name || '').toLowerCase();
  if (
    name.includes('leaf') ||
    name.includes('leaves') ||
    name.includes('flower') ||
    name.includes('grass') ||
    name.includes('glass')
  ) {
    return true;
  }
  if (mat.transparent) return true;
  return false;
}

function ensureRenderMaterialProperties(mat: THREE.Material): void {
  if (mat instanceof THREE.MeshStandardMaterial) {
    if (mat.alphaTest > 0 || mat.transparent) {
      mat.side = THREE.DoubleSide;
    }
  }
}

function computeComponentBounds(positions: Float32Array): {
  min: THREE.Vector3;
  max: THREE.Vector3;
} {
  const min = new THREE.Vector3(Infinity, Infinity, Infinity);
  const max = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    if (x < min.x) min.x = x;
    if (y < min.y) min.y = y;
    if (z < min.z) min.z = z;
    if (x > max.x) max.x = x;
    if (y > max.y) max.y = y;
    if (z > max.z) max.z = z;
  }
  if (!Number.isFinite(min.x)) {
    min.set(0, 0, 0);
    max.set(0, 0, 0);
  }
  return { min, max };
}

function computeAssemblyStats(components: VisualComponent[]): {
  min: THREE.Vector3;
  max: THREE.Vector3;
  boundingRadius: number;
  volume: number;
} {
  const min = new THREE.Vector3(Infinity, Infinity, Infinity);
  const max = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
  let maxDistSq = 0;
  let signedVol = 0;

  for (const c of components) {
    min.min(c.min);
    max.max(c.max);
    const pos = c.positions;
    for (let i = 0; i < pos.length; i += 9) {
      const ax = pos[i];
      const ay = pos[i + 1];
      const az = pos[i + 2];
      const bx = pos[i + 3];
      const by = pos[i + 4];
      const bz = pos[i + 5];
      const cx = pos[i + 6];
      const cy = pos[i + 7];
      const cz = pos[i + 8];

      const da = ax * ax + ay * ay + az * az;
      const db = bx * bx + by * by + bz * bz;
      const dc = cx * cx + cy * cy + cz * cz;
      if (da > maxDistSq) maxDistSq = da;
      if (db > maxDistSq) maxDistSq = db;
      if (dc > maxDistSq) maxDistSq = dc;

      if (c.cappable) {
        const cxv = by * cz - bz * cy;
        const cyv = bz * cx - bx * cz;
        const czv = bx * cy - by * cx;
        signedVol += (ax * cxv + ay * cyv + az * czv) / 6;
      }
    }
  }

  if (!Number.isFinite(min.x)) {
    min.set(0, 0, 0);
    max.set(0, 0, 0);
  }

  const sx = Math.max(0.01, max.x - min.x);
  const sy = Math.max(0.01, max.y - min.y);
  const sz = Math.max(0.01, max.z - min.z);
  const boxApprox = sx * sy * sz * 0.45;
  const volume = signedVol > 1e-5 ? signedVol : boxApprox;

  return {
    min,
    max,
    boundingRadius: Math.sqrt(maxDistSq),
    volume,
  };
}

function readNormalizedColor(
  attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
  index: number
): [number, number, number, number] {
  const itemSize = attr.itemSize;
  const r = attr.getX(index);
  const g = itemSize >= 2 ? attr.getY(index) : r;
  const b = itemSize >= 3 ? attr.getZ(index) : r;
  const a = itemSize >= 4 ? attr.getW(index) : 1;
  return [r, g, b, a];
}

function decomposeGroupTrianglesIntoComponents(
  posAttr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
  normAttr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined,
  uvAttr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined,
  uv1Attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined,
  colAttr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined,
  indices: number[],
  worldMatrix: THREE.Matrix4,
  normalMatrix: THREE.Matrix3,
  material: THREE.Material,
  materialKind: PropMaterialKind,
  isCapSurface = false
): VisualComponent[] {
  const triCount = Math.floor(indices.length / 3);
  if (triCount === 0) return [];

  // Transform unique positions first and weld by quantized coordinates for connected components
  const vertCount = posAttr.count;
  const worldPos = new Float32Array(vertCount * 3);
  const worldNorm = new Float32Array(vertCount * 3);
  const remap = new Int32Array(vertCount);
  const weldMap = new Map<string, number>();
  let nextWeld = 0;

  for (let i = 0; i < vertCount; i++) {
    _vA.fromBufferAttribute(posAttr, i).applyMatrix4(worldMatrix);
    worldPos[i * 3] = _vA.x;
    worldPos[i * 3 + 1] = _vA.y;
    worldPos[i * 3 + 2] = _vA.z;

    if (normAttr) {
      _vB.fromBufferAttribute(normAttr, i).applyMatrix3(normalMatrix).normalize();
      worldNorm[i * 3] = _vB.x;
      worldNorm[i * 3 + 1] = _vB.y;
      worldNorm[i * 3 + 2] = _vB.z;
    }

    const kx = Math.round(_vA.x * 1e4);
    const ky = Math.round(_vA.y * 1e4);
    const kz = Math.round(_vA.z * 1e4);
    const key = `${kx},${ky},${kz}`;
    let wid = weldMap.get(key);
    if (wid === undefined) {
      wid = nextWeld++;
      weldMap.set(key, wid);
    }
    remap[i] = wid;
  }

  // Union-Find across welded vertices for fast connected component decomposition
  const parent = new Int32Array(nextWeld);
  for (let i = 0; i < nextWeld; i++) parent[i] = i;
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const unite = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  for (let t = 0; t < triCount; t++) {
    const ia = remap[indices[t * 3]];
    const ib = remap[indices[t * 3 + 1]];
    const ic = remap[indices[t * 3 + 2]];
    unite(ia, ib);
    unite(ib, ic);
  }

  const compTris = new Map<number, number[]>();
  for (let t = 0; t < triCount; t++) {
    const root = find(remap[indices[t * 3]]);
    let arr = compTris.get(root);
    if (!arr) {
      arr = [];
      compTris.set(root, arr);
    }
    arr.push(t);
  }

  ensureRenderMaterialProperties(material);
  const nonCapByMat = isNonCappableMaterial(material);
  const interiorMaterial = getInteriorMatForKind(materialKind);
  const results: VisualComponent[] = [];

  for (const tList of compTris.values()) {
    // Check component boundary ratio to detect flat open cards/sheets
    const edgeCounts = new Map<string, number>();
    for (const t of tList) {
      const a = remap[indices[t * 3]];
      const b = remap[indices[t * 3 + 1]];
      const c = remap[indices[t * 3 + 2]];
      for (const [u, v] of [
        [a, b],
        [b, c],
        [c, a],
      ]) {
        const ek = u < v ? `${u}:${v}` : `${v}:${u}`;
        edgeCounts.set(ek, (edgeCounts.get(ek) ?? 0) + 1);
      }
    }
    let boundaryEdges = 0;
    for (const cnt of edgeCounts.values()) {
      if (cnt === 1) boundaryEdges++;
    }
    const boundaryRatio = edgeCounts.size > 0 ? boundaryEdges / edgeCounts.size : 1;

    const cTri = tList.length;
    const positions = new Float32Array(cTri * 9);
    const normals = new Float32Array(cTri * 9);
    const uvs = uvAttr ? new Float32Array(cTri * 6) : null;
    const uv1s = uv1Attr ? new Float32Array(cTri * 6) : null;
    const colors = colAttr ? new Float32Array(cTri * 12) : null;

    for (let k = 0; k < cTri; k++) {
      const t = tList[k];
      const i0 = indices[t * 3];
      const i1 = indices[t * 3 + 1];
      const i2 = indices[t * 3 + 2];

      _vA.set(worldPos[i0 * 3], worldPos[i0 * 3 + 1], worldPos[i0 * 3 + 2]);
      _vB.set(worldPos[i1 * 3], worldPos[i1 * 3 + 1], worldPos[i1 * 3 + 2]);
      _vC.set(worldPos[i2 * 3], worldPos[i2 * 3 + 1], worldPos[i2 * 3 + 2]);

      let fnx = 0;
      let fny = 1;
      let fnz = 0;
      if (!normAttr) {
        _e1.subVectors(_vB, _vA);
        _e2.subVectors(_vC, _vA);
        _cross.crossVectors(_e1, _e2).normalize();
        if (_cross.lengthSq() > 1e-8) {
          fnx = _cross.x;
          fny = _cross.y;
          fnz = _cross.z;
        }
      }

      const triVerts = [i0, i1, i2];
      for (let corner = 0; corner < 3; corner++) {
        const vi = triVerts[corner];
        const pOff = k * 9 + corner * 3;
        positions[pOff] = worldPos[vi * 3];
        positions[pOff + 1] = worldPos[vi * 3 + 1];
        positions[pOff + 2] = worldPos[vi * 3 + 2];

        if (normAttr) {
          normals[pOff] = worldNorm[vi * 3];
          normals[pOff + 1] = worldNorm[vi * 3 + 1];
          normals[pOff + 2] = worldNorm[vi * 3 + 2];
        } else {
          normals[pOff] = fnx;
          normals[pOff + 1] = fny;
          normals[pOff + 2] = fnz;
        }

        if (uvs && uvAttr) {
          const uOff = k * 6 + corner * 2;
          uvs[uOff] = uvAttr.getX(vi);
          uvs[uOff + 1] = uvAttr.getY(vi);
        }
        if (uv1s && uv1Attr) {
          const uOff = k * 6 + corner * 2;
          uv1s[uOff] = uv1Attr.getX(vi);
          uv1s[uOff + 1] = uv1Attr.getY(vi);
        }
        if (colors && colAttr) {
          const [cr, cg, cb, ca] = readNormalizedColor(colAttr, vi);
          const cOff = k * 12 + corner * 4;
          colors[cOff] = cr;
          colors[cOff + 1] = cg;
          colors[cOff + 2] = cb;
          colors[cOff + 3] = ca;
        }
      }
    }

    const { min, max } = computeComponentBounds(positions);
    const sx = max.x - min.x;
    const sy = max.y - min.y;
    const sz = max.z - min.z;
    const minDim = Math.min(sx, sy, sz);
    const maxDim = Math.max(sx, sy, sz);
    const isFlatSheet = maxDim > 0.05 && minDim < 0.008 && boundaryRatio > 0.25;
    const cappable = !nonCapByMat && !isFlatSheet && boundaryRatio < 0.42;

    results.push({
      material,
      materialKind,
      interiorMaterial,
      cappable,
      isCapSurface,
      triCount: cTri,
      positions,
      normals,
      uvs,
      uv1s,
      colors,
      min,
      max,
    });
  }

  return results;
}

function extractComponentsFromObject(
  root: THREE.Object3D,
  defaultKind: PropMaterialKind,
  scale = 1.0,
  overrideInteriorMat?: THREE.Material
): VisualComponent[] {
  const temp = root.clone();
  temp.position.set(0, 0, 0);
  temp.rotation.set(0, 0, 0);
  temp.scale.setScalar(scale);
  temp.updateMatrixWorld(true);

  const components: VisualComponent[] = [];

  temp.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const geom = obj.geometry as THREE.BufferGeometry;
    const posAttr = geom.getAttribute('position');
    if (!posAttr) return;

    const normAttr = geom.getAttribute('normal');
    const uvAttr = geom.getAttribute('uv');
    const uv1Attr = geom.getAttribute('uv1');
    const colAttr = geom.getAttribute('color');

    const indexAttr = geom.getIndex();
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    const groups =
      geom.groups.length > 0
        ? geom.groups
        : [{ start: 0, count: indexAttr ? indexAttr.count : posAttr.count, materialIndex: 0 }];

    _normalMat.getNormalMatrix(obj.matrixWorld);

    for (const grp of groups) {
      const mat = mats[grp.materialIndex ?? 0] ?? mats[0];
      if (!mat) continue;

      const indices: number[] = [];
      const end = grp.start + grp.count;
      if (indexAttr) {
        for (let i = grp.start; i < end; i++) {
          indices.push(indexAttr.getX(i));
        }
      } else {
        for (let i = grp.start; i < end; i++) {
          indices.push(i);
        }
      }

      const kind = inferKindFromMaterial(mat, defaultKind);
      const comps = decomposeGroupTrianglesIntoComponents(
        posAttr,
        normAttr,
        uvAttr,
        uv1Attr,
        colAttr,
        indices,
        obj.matrixWorld,
        _normalMat,
        mat,
        kind,
        false
      );
      if (overrideInteriorMat) {
        for (const c of comps) {
          c.interiorMaterial = overrideInteriorMat;
        }
      }
      components.push(...comps);
    }
  });

  return components;
}

export function recenterAssembly(assembly: VisualAssembly): THREE.Vector3 {
  // Use bounding center + area-weighted average for stable physical centering
  let areaSum = 0;
  const weighted = new THREE.Vector3();
  const min = new THREE.Vector3(Infinity, Infinity, Infinity);
  const max = new THREE.Vector3(-Infinity, -Infinity, -Infinity);

  for (const c of assembly.components) {
    const pos = c.positions;
    for (let i = 0; i < pos.length; i += 9) {
      _vA.set(pos[i], pos[i + 1], pos[i + 2]);
      _vB.set(pos[i + 3], pos[i + 4], pos[i + 5]);
      _vC.set(pos[i + 6], pos[i + 7], pos[i + 8]);

      min.min(_vA).min(_vB).min(_vC);
      max.max(_vA).max(_vB).max(_vC);

      _e1.subVectors(_vB, _vA);
      _e2.subVectors(_vC, _vA);
      _cross.crossVectors(_e1, _e2);
      const area = _cross.length() * 0.5;
      if (area > 1e-8) {
        areaSum += area;
        weighted.x += ((_vA.x + _vB.x + _vC.x) / 3) * area;
        weighted.y += ((_vA.y + _vB.y + _vC.y) / 3) * area;
        weighted.z += ((_vA.z + _vB.z + _vC.z) / 3) * area;
      }
    }
  }

  const offset =
    areaSum > 1e-6
      ? weighted.divideScalar(areaSum)
      : Number.isFinite(min.x)
        ? min.clone().add(max).multiplyScalar(0.5)
        : new THREE.Vector3();

  if (offset.lengthSq() > 1e-12) {
    for (const c of assembly.components) {
      const shifted = new Float32Array(c.positions.length);
      for (let i = 0; i < c.positions.length; i += 3) {
        shifted[i] = c.positions[i] - offset.x;
        shifted[i + 1] = c.positions[i + 1] - offset.y;
        shifted[i + 2] = c.positions[i + 2] - offset.z;
      }
      c.positions = shifted;
      c.min.sub(offset);
      c.max.sub(offset);
    }
    const stats = computeAssemblyStats(assembly.components);
    assembly.min.copy(stats.min);
    assembly.max.copy(stats.max);
    assembly.boundingRadius = stats.boundingRadius;
    assembly.volume = stats.volume;
  }

  return offset;
}

export function prepareVisualAssemblyFromObject(
  template: THREE.Object3D,
  defaultKind: PropMaterialKind,
  scale = 1.0,
  isTreeLike = false,
  centerMode: 'bounds_center' | 'trunk_base_center' = 'bounds_center'
): { assembly: VisualAssembly; localCenterOffset: THREE.Vector3 } {
  const cacheKey = `${template.uuid}_${defaultKind}_${scale.toFixed(4)}_${isTreeLike ? 'T' : 'P'}_${centerMode}`;
  const cached = templateCache.get(cacheKey);
  if (cached) {
    const assembly = {
      ...cached, components: [...cached.components],
      min: cached.min.clone(), max: cached.max.clone(),
    };
    pristineTemplates.set(assembly,cached);
    return { assembly, localCenterOffset: new THREE.Vector3() };
  }

  const components = extractComponentsFromObject(template, defaultKind, scale);
  const stats = computeAssemblyStats(components);

  // Determine pivot offset: center of bounding box (for props/rocks) or half-height center (for trees)
  const pivot = new THREE.Vector3(
    (stats.min.x + stats.max.x) * 0.5,
    centerMode === 'trunk_base_center'
      ? stats.min.y + Math.min(stats.max.y - stats.min.y, 3.6 * scale) * 0.5
      : (stats.min.y + stats.max.y) * 0.5,
    (stats.min.z + stats.max.z) * 0.5
  );

  for (const c of components) {
    for (let i = 0; i < c.positions.length; i += 3) {
      c.positions[i] -= pivot.x;
      c.positions[i + 1] -= pivot.y;
      c.positions[i + 2] -= pivot.z;
    }
    c.min.sub(pivot);
    c.max.sub(pivot);
  }

  const finalStats = computeAssemblyStats(components);
  const assembly: VisualAssembly = {
    components,
    min: finalStats.min,
    max: finalStats.max,
    boundingRadius: finalStats.boundingRadius,
    volume: finalStats.volume,
    isTreeLike,
  };

  const pristine = {
    components: components.map((c) => ({
      ...c,
      min: c.min.clone(),
      max: c.max.clone(),
    })),
    min: finalStats.min.clone(),
    max: finalStats.max.clone(),
    boundingRadius: finalStats.boundingRadius,
    volume: finalStats.volume,
    isTreeLike,
  };
  templateCache.set(cacheKey,pristine);
  pristineTemplates.set(assembly,pristine);

  return { assembly, localCenterOffset: pivot };
}

export function assemblyFromConvexPoly(poly: ConvexPolyhedron): VisualAssembly {
  const geom = buildBufferGeometry(poly);
  const lib = getMaterialLibrary();
  const posAttr = geom.getAttribute('position');
  const normAttr = geom.getAttribute('normal');
  const uvAttr = geom.getAttribute('uv');
  const components: VisualComponent[] = [];
  const primaryGroup = geom.groups.reduce<typeof geom.groups[number] | undefined>(
    (largest, group) => !largest || group.count > largest.count ? group : largest, undefined
  );

  for (const grp of geom.groups) {
    const matId = grp.materialIndex ?? 0;
    const mat = lib.sliceable[matId] ?? lib.sliceable[0];
    const kind = getKindFromMaterialId(matId);
    const intMat = lib.sliceable[getInteriorMaterialId(matId)] ?? getInteriorMatForKind(kind);

    const triCount = Math.floor(grp.count / 3);
    const positions = new Float32Array(triCount * 9);
    const normals = new Float32Array(triCount * 9);
    const uvs = new Float32Array(triCount * 6);

    for (let i = 0; i < grp.count; i++) {
      const vi = grp.start + i;
      const pOff = i * 3;
      positions[pOff] = posAttr.getX(vi);
      positions[pOff + 1] = posAttr.getY(vi);
      positions[pOff + 2] = posAttr.getZ(vi);
      normals[pOff] = normAttr.getX(vi);
      normals[pOff + 1] = normAttr.getY(vi);
      normals[pOff + 2] = normAttr.getZ(vi);
      const uOff = i * 2;
      uvs[uOff] = uvAttr.getX(vi);
      uvs[uOff + 1] = uvAttr.getY(vi);
    }

    const { min, max } = computeComponentBounds(positions);
    components.push({
      material: mat,
      materialKind: kind,
      interiorMaterial: intMat,
      cappable: true,
      isCapSurface: false,
      triCount,
      positions,
      normals,
      uvs,
      uv1s: null,
      colors: null,
      min,
      max,
    });
  }

  geom.dispose();
  const stats = computeAssemblyStats(components);
  return {
    components,
    min: stats.min,
    max: stats.max,
    boundingRadius: stats.boundingRadius,
    volume: poly.volume > 0 ? poly.volume : stats.volume,
    isTreeLike: false,
    impactMaterial: getImpactMaterialId(primaryGroup?.materialIndex ?? 0),
  };
}

export function mergeObjectIntoAssembly(
  assembly: VisualAssembly,
  decor: THREE.Object3D,
  defaultKind: PropMaterialKind
): void {
  decor.updateMatrixWorld(true);
  const wrapper = new THREE.Group();
  const clone = decor.clone();
  wrapper.add(clone);
  const newComps = extractComponentsFromObject(wrapper, defaultKind, 1.0);
  pristineTemplates.delete(assembly);
  assembly.components.push(...newComps);
  const stats = computeAssemblyStats(assembly.components);
  assembly.min.copy(stats.min);
  assembly.max.copy(stats.max);
  assembly.boundingRadius = stats.boundingRadius;
}

export function buildGroupFromAssembly(assembly: VisualAssembly): THREE.Group {
  const pristine = pristineTemplates.get(assembly);
  const cached = pristine && pristineMeshes.get(pristine);
  if (cached) return cached.clone();
  const group = new THREE.Group();

  // Batch components by shared THREE.Material instance to minimize draw calls
  const batches = new Map<THREE.Material, VisualComponent[]>();
  for (const c of assembly.components) {
    if (c.triCount === 0) continue;
    let list = batches.get(c.material);
    if (!list) {
      list = [];
      batches.set(c.material, list);
    }
    list.push(c);
  }

  for (const [mat, comps] of batches.entries()) {
    let totalTris = 0;
    let anyUv = false;
    let anyUv1 = false;
    let anyColor = false;
    for (const c of comps) {
      totalTris += c.triCount;
      if (c.uvs) anyUv = true;
      if (c.uv1s) anyUv1 = true;
      if (c.colors) anyColor = true;
    }
    if (totalTris === 0) continue;

    const vertCount = totalTris * 3;
    const positions = new Float32Array(vertCount * 3);
    const normals = new Float32Array(vertCount * 3);
    const uvs = anyUv ? new Float32Array(vertCount * 2) : null;
    const uv1s = anyUv1 ? new Float32Array(vertCount * 2) : null;
    const colors = anyColor ? new Float32Array(vertCount * 4) : null;

    let triCursor = 0;
    for (const c of comps) {
      const vStart = triCursor * 3;
      positions.set(c.positions, vStart * 3);
      normals.set(c.normals, vStart * 3);
      if (uvs && c.uvs) {
        uvs.set(c.uvs, vStart * 2);
      }
      if (uv1s && c.uv1s) {
        uv1s.set(c.uv1s, vStart * 2);
      }
      if (colors) {
        if (c.colors) {
          colors.set(c.colors, vStart * 4);
        } else {
          // Fill white for uncolored parts sharing the same material
          const cStart = vStart * 4;
          const cEnd = cStart + c.triCount * 12;
          for (let i = cStart; i < cEnd; i++) colors[i] = 1;
        }
      }
      triCursor += c.triCount;
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    if (uvs) geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    if (uv1s) geom.setAttribute('uv1', new THREE.BufferAttribute(uv1s, 2));
    if (colors) geom.setAttribute('color', new THREE.BufferAttribute(colors, 4));
    geom.computeBoundingBox();
    geom.computeBoundingSphere();

    const mesh = new THREE.Mesh(geom, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    if (pristine) pristineGeometries.add(geom);
  }

  if (pristine) pristineMeshes.set(pristine,group.clone());
  return group;
}

export function disposeGroupGeometries(group: THREE.Group): void {
  group.traverse((obj) => {
    if (obj instanceof THREE.Mesh && !pristineGeometries.has(obj.geometry)) {
      obj.geometry.dispose();
    }
  });
}

export function detachPristineGeometriesForScaling(
  group: THREE.Group
): { mesh: THREE.Mesh; basePositions: Float32Array }[] {
  const entries: { mesh: THREE.Mesh; basePositions: Float32Array }[] = [];
  group.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    if (pristineGeometries.has(mesh.geometry) || !mesh.geometry.userData.__sizeUnique) {
      mesh.geometry = mesh.geometry.clone();
      mesh.geometry.userData.__sizeUnique = true;
    }
    const pos = mesh.geometry.getAttribute('position');
    if (pos) {
      entries.push({
        mesh,
        basePositions: new Float32Array(pos.array as ArrayLike<number>),
      });
    }
  });
  return entries;
}

export function cloneAssemblyPositions(assembly: VisualAssembly): VisualAssembly {
  return {
    components: assembly.components.map((c) => ({
      ...c,
      positions: new Float32Array(c.positions),
      min: c.min.clone(),
      max: c.max.clone(),
    })),
    min: assembly.min.clone(),
    max: assembly.max.clone(),
    boundingRadius: assembly.boundingRadius,
    volume: assembly.volume,
    isTreeLike: assembly.isTreeLike,
    impactMaterial: assembly.impactMaterial,
  };
}

export function combineVisualAssemblies(parts: readonly {
  assembly: VisualAssembly; offset: THREE.Vector3; rotation: THREE.Quaternion;
}[]): VisualAssembly {
  const point = new THREE.Vector3();
  const components = parts.flatMap(({ assembly, offset, rotation }) =>
    cloneAssemblyPositions(assembly).components.map((component) => {
      component.normals = new Float32Array(component.normals);
      component.min.setScalar(Infinity);
      component.max.setScalar(-Infinity);
      for (let i = 0; i < component.positions.length; i += 3) {
        point.fromArray(component.positions, i).applyQuaternion(rotation).add(offset).toArray(component.positions, i);
        component.min.min(point);
        component.max.max(point);
        point.fromArray(component.normals, i).applyQuaternion(rotation).toArray(component.normals, i);
      }
      return component;
    }));
  return { components, ...computeAssemblyStats(components), isTreeLike: false,
    volume: parts.reduce((sum, part) => sum + part.assembly.volume, 0), impactMaterial: parts[0]?.assembly.impactMaterial };
}

function makeHullFromPoints(
  pts: number[],
  kind: PropMaterialKind,
  maxVerts = 220
): RAPIER.ColliderDesc | null {
  if (pts.length < 12) return null;
  // Subsample if huge to keep convexHull fast and stable
  let finalPts: Float32Array;
  const count = pts.length / 3;
  if (count > maxVerts) {
    finalPts = new Float32Array(maxVerts * 3);
    const step = count / maxVerts;
    for (let i = 0; i < maxVerts; i++) {
      const idx = Math.floor(i * step) * 3;
      finalPts[i * 3] = pts[idx];
      finalPts[i * 3 + 1] = pts[idx + 1];
      finalPts[i * 3 + 2] = pts[idx + 2];
    }
  } else {
    finalPts = new Float32Array(pts);
  }

  const desc = RAPIER.ColliderDesc.convexHull(finalPts);
  if (!desc) return null;
  const matCfg = CONFIG.materials[kind];
  desc
    .setDensity(matCfg.density)
    .setFriction(matCfg.friction)
    .setRestitution(matCfg.restitution)
    .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS);
  return desc;
}

function collectComponentPoints(comp: VisualComponent, strideMult = 1): number[] {
  const pts: number[] = [];
  const pos = comp.positions;
  const step = (pos.length > 900 ? 9 : 3) * strideMult;
  for (let i = 0; i < pos.length; i += step) {
    pts.push(pos[i], pos[i + 1], pos[i + 2]);
  }
  return pts;
}

export function createColliderDescsForAssembly(
  assembly: VisualAssembly,
  kind: PropMaterialKind,
  allowBoxFallback = true,
  maxHullVerts = 220
): RAPIER.ColliderDesc[] {
  const pristine = allowBoxFallback ? pristineTemplates.get(assembly) : undefined;
  const cached = pristine && pristineColliders.get(pristine);
  if (cached) return cached;
  const descs: RAPIER.ColliderDesc[] = [];
  const matCfg = CONFIG.materials[kind];
  const pointStrideMult = maxHullVerts < 100 ? 2 : 1;

  if (assembly.isTreeLike && assembly.components.length > 1) {
    // Separate solid trunk/branches from canopy/leaves so player can walk under canopy
    const trunkPts: number[] = [];
    const canopyPts: number[] = [];

    for (const c of assembly.components) {
      if (c.triCount === 0) continue;
      const sx = c.max.x - c.min.x;
      const sy = c.max.y - c.min.y;
      const sz = c.max.z - c.min.z;
      const pts = collectComponentPoints(c, pointStrideMult);
      // Trunk/main vertical bark components vs wide upper canopy/leaf blobs
      const isTrunkLike =
        c.cappable && (sy > Math.max(sx, sz) * 1.15 || c.min.y <= assembly.min.y + 0.35);
      if (isTrunkLike) trunkPts.push(...pts);
      else canopyPts.push(...pts);
    }

    const trunkDesc = makeHullFromPoints(trunkPts, kind, maxHullVerts);
    if (trunkDesc) descs.push(trunkDesc);
    const canopyDesc = makeHullFromPoints(canopyPts, kind, maxHullVerts);
    if (canopyDesc) descs.push(canopyDesc);
  } else if (assembly.components.length > 1 && assembly.boundingRadius > 1.15) {
    // Cluster multi-component objects into up to 5 spatial/component compound hulls
    const activeComps = assembly.components.filter((c) => c.triCount > 0 && !c.isCapSurface);
    if (activeComps.length > 1 && activeComps.length <= 5) {
      for (const c of activeComps) {
        const d = makeHullFromPoints(collectComponentPoints(c, pointStrideMult), kind, maxHullVerts);
        if (d) descs.push(d);
      }
    }
  }

  if (descs.length === 0) {
    const allPts: number[] = [];
    for (const c of assembly.components) {
      if (c.triCount === 0) continue;
      allPts.push(...collectComponentPoints(c, pointStrideMult));
    }
    const single = makeHullFromPoints(allPts, kind, maxHullVerts);
    if (single) descs.push(single);
  }

  // Cuboid fallback if geometry was purely coplanar (e.g. a sliced flat leaf sheet)
  if (descs.length === 0 && allowBoxFallback) {
    const cx = (assembly.min.x + assembly.max.x) * 0.5;
    const cy = (assembly.min.y + assembly.max.y) * 0.5;
    const cz = (assembly.min.z + assembly.max.z) * 0.5;
    const hx = Math.max(0.03, (assembly.max.x - assembly.min.x) * 0.5);
    const hy = Math.max(0.03, (assembly.max.y - assembly.min.y) * 0.5);
    const hz = Math.max(0.03, (assembly.max.z - assembly.min.z) * 0.5);
    const cub = RAPIER.ColliderDesc.cuboid(hx, hy, hz)
      .setTranslation(cx, cy, cz)
      .setDensity(matCfg.density)
      .setFriction(matCfg.friction)
      .setRestitution(matCfg.restitution)
      .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS);
    descs.push(cub);
  }

  if (pristine) pristineColliders.set(pristine,descs);
  return descs;
}

function lerpVertex(a: VertexSample, b: VertexSample, t: number): VertexSample {
  let nx = a.nx + (b.nx - a.nx) * t;
  let ny = a.ny + (b.ny - a.ny) * t;
  let nz = a.nz + (b.nz - a.nz) * t;
  const nLen = Math.hypot(nx, ny, nz);
  if (nLen > 1e-8) {
    nx /= nLen;
    ny /= nLen;
    nz /= nLen;
  } else {
    nx = a.nx;
    ny = a.ny;
    nz = a.nz;
  }

  return {
    px: a.px + (b.px - a.px) * t,
    py: a.py + (b.py - a.py) * t,
    pz: a.pz + (b.pz - a.pz) * t,
    nx,
    ny,
    nz,
    u: a.u + (b.u - a.u) * t,
    v: a.v + (b.v - a.v) * t,
    u1: a.u1 + (b.u1 - a.u1) * t,
    v1: a.v1 + (b.v1 - a.v1) * t,
    cr: a.cr + (b.cr - a.cr) * t,
    cg: a.cg + (b.cg - a.cg) * t,
    cb: a.cb + (b.cb - a.cb) * t,
    ca: a.ca + (b.ca - a.ca) * t,
    hasUv: a.hasUv,
    hasUv1: a.hasUv1,
    hasColor: a.hasColor,
  };
}

function readTriVert(comp: VisualComponent, triIdx: number, corner: number): VertexSample {
  const pOff = triIdx * 9 + corner * 3;
  const uOff = triIdx * 6 + corner * 2;
  const cOff = triIdx * 12 + corner * 4;
  return {
    px: comp.positions[pOff],
    py: comp.positions[pOff + 1],
    pz: comp.positions[pOff + 2],
    nx: comp.normals[pOff],
    ny: comp.normals[pOff + 1],
    nz: comp.normals[pOff + 2],
    u: comp.uvs ? comp.uvs[uOff] : 0,
    v: comp.uvs ? comp.uvs[uOff + 1] : 0,
    u1: comp.uv1s ? comp.uv1s[uOff] : 0,
    v1: comp.uv1s ? comp.uv1s[uOff + 1] : 0,
    cr: comp.colors ? comp.colors[cOff] : 1,
    cg: comp.colors ? comp.colors[cOff + 1] : 1,
    cb: comp.colors ? comp.colors[cOff + 2] : 1,
    ca: comp.colors ? comp.colors[cOff + 3] : 1,
    hasUv: comp.uvs !== null,
    hasUv1: comp.uv1s !== null,
    hasColor: comp.colors !== null,
  };
}

function pushTriangle(bucket: RawTriBucket, a: VertexSample, b: VertexSample, c: VertexSample): void {
  // Reject degenerate triangles
  const e1x = b.px - a.px;
  const e1y = b.py - a.py;
  const e1z = b.pz - a.pz;
  const e2x = c.px - a.px;
  const e2y = c.py - a.py;
  const e2z = c.pz - a.pz;
  const cx = e1y * e2z - e1z * e2y;
  const cy = e1z * e2x - e1x * e2z;
  const cz = e1x * e2y - e1y * e2x;
  if (cx * cx + cy * cy + cz * cz < 1e-13) return;

  bucket.positions.push(a.px, a.py, a.pz, b.px, b.py, b.pz, c.px, c.py, c.pz);
  bucket.normals.push(a.nx, a.ny, a.nz, b.nx, b.ny, b.nz, c.nx, c.ny, c.nz);
  if (bucket.uvs) bucket.uvs.push(a.u, a.v, b.u, b.v, c.u, c.v);
  if (bucket.uv1s) bucket.uv1s.push(a.u1, a.v1, b.u1, b.v1, c.u1, c.v1);
  if (bucket.colors) {
    bucket.colors.push(
      a.cr, a.cg, a.cb, a.ca,
      b.cr, b.cg, b.cb, b.ca,
      c.cr, c.cg, c.cb, c.ca
    );
  }
}

function finalizeBucket(bucket: RawTriBucket): VisualComponent | null {
  const triCount = Math.floor(bucket.positions.length / 9);
  if (triCount === 0) return null;
  const positions = new Float32Array(bucket.positions);
  const normals = new Float32Array(bucket.normals);
  const uvs = bucket.uvs ? new Float32Array(bucket.uvs) : null;
  const uv1s = bucket.uv1s ? new Float32Array(bucket.uv1s) : null;
  const colors = bucket.colors ? new Float32Array(bucket.colors) : null;
  const { min, max } = computeComponentBounds(positions);
  return {
    material: bucket.material,
    materialKind: bucket.materialKind,
    interiorMaterial: bucket.interiorMaterial,
    cappable: bucket.cappable,
    isCapSurface: bucket.isCapSurface,
    triCount,
    positions,
    normals,
    uvs,
    uv1s,
    colors,
    min,
    max,
  };
}

function signedArea2D(pts: THREE.Vector2[]): number {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    area += a.x * b.y - b.x * a.y;
  }
  return area * 0.5;
}

function pointInPoly2D(pt: THREE.Vector2, poly: THREE.Vector2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect =
      yi > pt.y !== yj > pt.y &&
      pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function simplifyLoop2D(pts: THREE.Vector2[]): THREE.Vector2[] {
  if (pts.length < 3) return [];
  const out: THREE.Vector2[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (out.length === 0 || p.distanceToSquared(out[out.length - 1]) > 1e-10) {
      out.push(p);
    }
  }
  if (out.length > 1 && out[0].distanceToSquared(out[out.length - 1]) <= 1e-10) {
    out.pop();
  }
  if (out.length < 3) return [];

  const clean: THREE.Vector2[] = [];
  for (let i = 0; i < out.length; i++) {
    const prev = out[(i - 1 + out.length) % out.length];
    const curr = out[i];
    const next = out[(i + 1) % out.length];
    const e1x = curr.x - prev.x;
    const e1y = curr.y - prev.y;
    const e2x = next.x - curr.x;
    const e2y = next.y - curr.y;
    const l1 = e1x * e1x + e1y * e1y;
    const l2 = e2x * e2x + e2y * e2y;
    if (l1 <= 1e-10 || l2 <= 1e-10) continue;
    const cross = e1x * e2y - e1y * e2x;
    if (cross * cross > 1e-9 * l1 * l2) {
      clean.push(curr);
    }
  }
  return clean.length >= 3 ? clean : [];
}

function buildCapFromSegments(
  segments: { ax: number; ay: number; az: number; bx: number; by: number; bz: number }[],
  localNormal: THREE.Vector3,
  localOffset: number,
  interiorMaterial: THREE.Material,
  materialKind: PropMaterialKind,
  capWorldPtsOut: THREE.Vector3[],
  bodyPos: THREE.Vector3,
  bodyQuat: THREE.Quaternion
): { posCap: VisualComponent | null; negCap: VisualComponent | null } {
  if (segments.length < 3) return { posCap: null, negCap: null };

  const refAxis =
    Math.abs(localNormal.y) < 0.9
      ? new THREE.Vector3(0, 1, 0)
      : new THREE.Vector3(1, 0, 0);
  const uAxis = new THREE.Vector3().crossVectors(refAxis, localNormal).normalize();
  const vAxis = new THREE.Vector3().crossVectors(localNormal, uAxis).normalize();
  const planeOrigin = localNormal.clone().multiplyScalar(localOffset);

  const to2D = (x: number, y: number, z: number): THREE.Vector2 => {
    const dx = x - planeOrigin.x;
    const dy = y - planeOrigin.y;
    const dz = z - planeOrigin.z;
    return new THREE.Vector2(
      dx * uAxis.x + dy * uAxis.y + dz * uAxis.z,
      dx * vAxis.x + dy * vAxis.y + dz * vAxis.z
    );
  };

  const segs2D = segments
    .map((s) => ({
      a: to2D(s.ax, s.ay, s.az),
      b: to2D(s.bx, s.by, s.bz),
      used: false,
    }))
    .filter((s) => s.a.distanceToSquared(s.b) > 1e-10);

  if (segs2D.length < 3) return { posCap: null, negCap: null };

  // Chain directed segments into closed loops
  const loops2D: THREE.Vector2[][] = [];
  const tightSnapSq = 0.002 * 0.002;
  const looseSnapSq = 0.025 * 0.025;

  for (let i = 0; i < segs2D.length; i++) {
    if (segs2D[i].used) continue;
    segs2D[i].used = true;
    const loop: THREE.Vector2[] = [segs2D[i].a.clone(), segs2D[i].b.clone()];
    let curr = segs2D[i].b;
    const start = segs2D[i].a;

    for (let guard = 0; guard < segs2D.length; guard++) {
      if (loop.length >= 3 && curr.distanceToSquared(start) <= tightSnapSq) {
        break;
      }
      let bestIdx = -1;
      let bestDistSq = looseSnapSq;
      for (let j = 0; j < segs2D.length; j++) {
        if (segs2D[j].used) continue;
        const dSq = curr.distanceToSquared(segs2D[j].a);
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestIdx = j;
          if (dSq <= tightSnapSq) break;
        }
      }
      if (bestIdx === -1) break;
      segs2D[bestIdx].used = true;
      curr = segs2D[bestIdx].b;
      loop.push(curr.clone());
    }

    // Only accept closed loops — never bridge across open gaps!
    if (loop.length >= 3 && curr.distanceToSquared(start) <= looseSnapSq) {
      const cleaned = simplifyLoop2D(loop);
      if (cleaned.length >= 3) {
        loops2D.push(cleaned);
      }
    }
  }

  if (loops2D.length === 0) return { posCap: null, negCap: null };

  const outers: { pts: THREE.Vector2[]; area: number; holes: THREE.Vector2[][] }[] = [];
  const holes: { pts: THREE.Vector2[]; area: number }[] = [];

  for (const lp of loops2D) {
    const area = signedArea2D(lp);
    if (Math.abs(area) < 1e-6) continue;
    if (area > 0) {
      outers.push({ pts: lp, area, holes: [] });
    } else {
      holes.push({ pts: lp, area: Math.abs(area) });
    }
  }

  if (outers.length === 0) return { posCap: null, negCap: null };

  // Assign each hole to the smallest-area outer loop containing it
  for (const h of holes) {
    let bestOuter: (typeof outers)[0] | null = null;
    for (const o of outers) {
      if (pointInPoly2D(h.pts[0], o.pts)) {
        if (!bestOuter || o.area < bestOuter.area) {
          bestOuter = o;
        }
      }
    }
    if (bestOuter) {
      bestOuter.holes.push(h.pts);
    }
  }

  const posBucket: RawTriBucket = {
    material: interiorMaterial,
    materialKind,
    interiorMaterial,
    cappable: true,
    isCapSurface: true,
    positions: [],
    normals: [],
    uvs: [],
    uv1s: null,
    colors: null,
  };
  const negBucket: RawTriBucket = {
    material: interiorMaterial,
    materialKind,
    interiorMaterial,
    cappable: true,
    isCapSurface: true,
    positions: [],
    normals: [],
    uvs: [],
    uv1s: null,
    colors: null,
  };

  const to3D = (p2: THREE.Vector2) =>
    new THREE.Vector3(
      planeOrigin.x + uAxis.x * p2.x + vAxis.x * p2.y,
      planeOrigin.y + uAxis.y * p2.x + vAxis.y * p2.y,
      planeOrigin.z + uAxis.z * p2.x + vAxis.z * p2.y
    );

  for (const o of outers) {
    const allPts2D = [...o.pts, ...o.holes.flat()];
    const allPts3D = allPts2D.map(to3D);

    // Emit world-space boundary points of outer loop for seam VFX
    for (let i = 0; i < o.pts.length; i++) {
      capWorldPtsOut.push(allPts3D[i].clone().applyQuaternion(bodyQuat).add(bodyPos));
    }

    const tris = THREE.ShapeUtils.triangulateShape(o.pts, o.holes);
    for (const [ia, ib, ic] of tris) {
      const p2a = allPts2D[ia];
      const p2b = allPts2D[ib];
      const p2c = allPts2D[ic];
      // Enforce CCW orientation in 2D (area > 0 -> normal = +localNormal)
      const cross2d =
        (p2b.x - p2a.x) * (p2c.y - p2a.y) - (p2b.y - p2a.y) * (p2c.x - p2a.x);
      const i0 = ia;
      const i1 = cross2d >= 0 ? ib : ic;
      const i2 = cross2d >= 0 ? ic : ib;
      const q2a = allPts2D[i0];
      const q2b = allPts2D[i1];
      const q2c = allPts2D[i2];
      const p3a = allPts3D[i0];
      const p3b = allPts3D[i1];
      const p3c = allPts3D[i2];

      const makeCapSample = (p3: THREE.Vector3, p2: THREE.Vector2, nSign: number): VertexSample => ({
        px: p3.x,
        py: p3.y,
        pz: p3.z,
        nx: localNormal.x * nSign,
        ny: localNormal.y * nSign,
        nz: localNormal.z * nSign,
        u: p2.x * 0.5,
        v: p2.y * 0.5,
        u1: 0,
        v1: 0,
        cr: 1,
        cg: 1,
        cb: 1,
        ca: 1,
        hasUv: true,
        hasUv1: false,
        hasColor: false,
      });

      // Negative cap faces +localNormal (CCW: a, b, c)
      pushTriangle(
        negBucket,
        makeCapSample(p3a, q2a, 1),
        makeCapSample(p3b, q2b, 1),
        makeCapSample(p3c, q2c, 1)
      );
      // Positive cap faces -localNormal (reversed winding: a, c, b)
      pushTriangle(
        posBucket,
        makeCapSample(p3a, q2a, -1),
        makeCapSample(p3c, q2c, -1),
        makeCapSample(p3b, q2b, -1)
      );
    }
  }

  return {
    posCap: finalizeBucket(posBucket),
    negCap: finalizeBucket(negBucket),
  };
}

function getAabbPlaneRange(
  min: THREE.Vector3,
  max: THREE.Vector3,
  n: THREE.Vector3,
  offset: number
): { minD: number; maxD: number } {
  const pxMin = n.x >= 0 ? min.x : max.x;
  const pyMin = n.y >= 0 ? min.y : max.y;
  const pzMin = n.z >= 0 ? min.z : max.z;
  const pxMax = n.x >= 0 ? max.x : min.x;
  const pyMax = n.y >= 0 ? max.y : min.y;
  const pzMax = n.z >= 0 ? max.z : min.z;
  return {
    minD: n.x * pxMin + n.y * pyMin + n.z * pzMin - offset,
    maxD: n.x * pxMax + n.y * pyMax + n.z * pzMax - offset,
  };
}

function computeSpanAlongAxis(assembly: VisualAssembly, axis: THREE.Vector3): number {
  let minP = Infinity;
  let maxP = -Infinity;
  for (const c of assembly.components) {
    const pos = c.positions;
    for (let i = 0; i < pos.length; i += 3) {
      const p = pos[i] * axis.x + pos[i + 1] * axis.y + pos[i + 2] * axis.z;
      if (p < minP) minP = p;
      if (p > maxP) maxP = p;
    }
  }
  return Number.isFinite(minP) ? maxP - minP : 0;
}

export function sliceVisualAssembly(
  assembly: VisualAssembly,
  bodyPos: THREE.Vector3,
  bodyQuat: THREE.Quaternion,
  worldNormal: THREE.Vector3,
  worldOffset: number,
  fracture = false
): VisualSliceResult | null {
  _invQuat.copy(bodyQuat).invert();
  _localNormal.copy(worldNormal).applyQuaternion(_invQuat).normalize();
  _planePoint.copy(worldNormal).multiplyScalar(worldOffset).sub(bodyPos).applyQuaternion(_invQuat);
  const localOffset = _localNormal.dot(_planePoint);

  const eps = 1e-5 * Math.max(1, assembly.boundingRadius);

  // Quick whole-assembly AABB check
  const wholeRange = getAabbPlaneRange(assembly.min, assembly.max, _localNormal, localOffset);
  if (wholeRange.minD > eps || wholeRange.maxD < -eps) {
    return null;
  }

  const posComponents: VisualComponent[] = [];
  const negComponents: VisualComponent[] = [];
  const capWorldPoints: THREE.Vector3[] = [];
  const seamWorldSegments: THREE.Vector3[] = [];
  const pooledSegsByIntMat = new Map<
    THREE.Material,
    {
      kind: PropMaterialKind;
      segs: { ax: number; ay: number; az: number; bx: number; by: number; bz: number }[];
    }
  >();

  for (const comp of assembly.components) {
    if (comp.triCount === 0) continue;

    const range = getAabbPlaneRange(comp.min, comp.max, _localNormal, localOffset);
    if (range.minD > eps) {
      posComponents.push({ ...comp, min: comp.min.clone(), max: comp.max.clone() });
      continue;
    }
    if (range.maxD < -eps) {
      negComponents.push({ ...comp, min: comp.min.clone(), max: comp.max.clone() });
      continue;
    }

    // Component straddles plane — clip triangles and preserve all vertex attributes
    const posBucket: RawTriBucket = {
      material: comp.material,
      materialKind: comp.materialKind,
      interiorMaterial: comp.interiorMaterial,
      cappable: comp.cappable,
      isCapSurface: comp.isCapSurface,
      positions: [],
      normals: [],
      uvs: comp.uvs ? [] : null,
      uv1s: comp.uv1s ? [] : null,
      colors: comp.colors ? [] : null,
    };
    const negBucket: RawTriBucket = {
      material: comp.material,
      materialKind: comp.materialKind,
      interiorMaterial: comp.interiorMaterial,
      cappable: comp.cappable,
      isCapSurface: comp.isCapSurface,
      positions: [],
      normals: [],
      uvs: comp.uvs ? [] : null,
      uv1s: comp.uv1s ? [] : null,
      colors: comp.colors ? [] : null,
    };

    let segPool = pooledSegsByIntMat.get(comp.interiorMaterial);
    if (comp.cappable && !segPool) {
      segPool = { kind: comp.materialKind, segs: [] };
      pooledSegsByIntMat.set(comp.interiorMaterial, segPool);
    }

    for (let t = 0; t < comp.triCount; t++) {
      const v0 = readTriVert(comp, t, 0);
      const v1 = readTriVert(comp, t, 1);
      const v2 = readTriVert(comp, t, 2);

      const d0 = _localNormal.x * v0.px + _localNormal.y * v0.py + _localNormal.z * v0.pz - localOffset;
      const d1 = _localNormal.x * v1.px + _localNormal.y * v1.py + _localNormal.z * v1.pz - localOffset;
      const d2 = _localNormal.x * v2.px + _localNormal.y * v2.py + _localNormal.z * v2.pz - localOffset;

      const s0 = d0 > eps ? 1 : d0 < -eps ? -1 : 0;
      const s1 = d1 > eps ? 1 : d1 < -eps ? -1 : 0;
      const s2 = d2 > eps ? 1 : d2 < -eps ? -1 : 0;

      if (s0 >= 0 && s1 >= 0 && s2 >= 0) {
        pushTriangle(posBucket, v0, v1, v2);
        const onPlane = [
          s0 === 0 ? v0 : null,
          s1 === 0 ? v1 : null,
          s2 === 0 ? v2 : null,
        ].filter((x): x is VertexSample => x !== null);
        if (onPlane.length === 2 && comp.cappable && segPool) {
          emitOrientedSegment(v0, v1, v2, onPlane[0], onPlane[1], _localNormal, segPool.segs);
        }
        continue;
      }

      if (s0 <= 0 && s1 <= 0 && s2 <= 0) {
        pushTriangle(negBucket, v0, v1, v2);
        continue;
      }

      // Straddling triangle — Sutherland-Hodgman split into posPoly & negPoly
      const tri = [v0, v1, v2];
      const dists = [d0, d1, d2];
      const sides = [s0, s1, s2];
      const posPoly: VertexSample[] = [];
      const negPoly: VertexSample[] = [];
      const cutPts: VertexSample[] = [];

      for (let i = 0; i < 3; i++) {
        const next = (i + 1) % 3;
        const a = tri[i];
        const b = tri[next];
        const da = dists[i];
        const db = dists[next];
        const sa = sides[i];
        const sb = sides[next];

        if (sa >= 0) {
          const snapped = sa === 0 ? snapToPlane(a, _localNormal, da) : a;
          posPoly.push(snapped);
          if (sa === 0) cutPts.push(snapped);
        }
        if (sa <= 0) {
          const snapped = sa === 0 ? snapToPlane(a, _localNormal, da) : a;
          negPoly.push(snapped);
        }

        if ((sa > 0 && sb < 0) || (sa < 0 && sb > 0)) {
          const interp = lerpVertex(a, b, da / (da - db));
          const di =
            _localNormal.x * interp.px +
            _localNormal.y * interp.py +
            _localNormal.z * interp.pz -
            localOffset;
          const snapped = snapToPlane(interp, _localNormal, di);
          posPoly.push(snapped);
          negPoly.push(snapped);
          cutPts.push(snapped);
        }
      }

      if (posPoly.length >= 3) {
        pushTriangle(posBucket, posPoly[0], posPoly[1], posPoly[2]);
        if (posPoly.length === 4) {
          pushTriangle(posBucket, posPoly[0], posPoly[2], posPoly[3]);
        }
      }
      if (negPoly.length >= 3) {
        pushTriangle(negBucket, negPoly[0], negPoly[1], negPoly[2]);
        if (negPoly.length === 4) {
          pushTriangle(negBucket, negPoly[0], negPoly[2], negPoly[3]);
        }
      }

      if (cutPts.length >= 2) {
        const pA = cutPts[0];
        const pB = cutPts[1];
        if (comp.cappable && seamWorldSegments.length < 256
          && Math.hypot(pA.px - pB.px, pA.py - pB.py, pA.pz - pB.pz) > 0.0001) {
          seamWorldSegments.push(
            new THREE.Vector3(pA.px, pA.py, pA.pz).applyQuaternion(bodyQuat).add(bodyPos),
            new THREE.Vector3(pB.px, pB.py, pB.pz).applyQuaternion(bodyQuat).add(bodyPos)
          );
        }
        if (comp.cappable && segPool) {
          emitOrientedSegment(v0, v1, v2, pA, pB, _localNormal, segPool.segs);
        } else if (capWorldPoints.length < 32) {
          capWorldPoints.push(
            new THREE.Vector3(pA.px, pA.py, pA.pz).applyQuaternion(bodyQuat).add(bodyPos)
          );
        }
      }
    }

    const posFin = finalizeBucket(posBucket);
    const negFin = finalizeBucket(negBucket);
    if (posFin) posComponents.push(posFin);
    if (negFin) negComponents.push(negFin);
  }

  // Generate closed cut caps per interior material (pooling exterior + previous cap loops together!)
  for (const [intMat, pool] of pooledSegsByIntMat.entries()) {
    if (pool.segs.length >= 3) {
      const { posCap, negCap } = buildCapFromSegments(
        pool.segs,
        _localNormal,
        localOffset,
        intMat,
        pool.kind,
        capWorldPoints,
        bodyPos,
        bodyQuat
      );
      if (posCap) posComponents.push(posCap);
      if (negCap) negComponents.push(negCap);
      if (fracture) {
        if (posCap) posCap.material = getFractureInterior(pool.kind);
        if (negCap) negCap.material = getFractureInterior(pool.kind);
      }
    }
    if (capWorldPoints.length === 0 && pool.segs.length > 0) {
      for (const s of pool.segs) {
        capWorldPoints.push(
          new THREE.Vector3(s.ax, s.ay, s.az).applyQuaternion(bodyQuat).add(bodyPos)
        );
        if (capWorldPoints.length >= 24) break;
      }
    }
  }

  if (posComponents.length === 0 || negComponents.length === 0) {
    return null;
  }

  const posStats = computeAssemblyStats(posComponents);
  const negStats = computeAssemblyStats(negComponents);

  const posAssembly: VisualAssembly = {
    components: posComponents,
    min: posStats.min,
    max: posStats.max,
    boundingRadius: posStats.boundingRadius,
    volume: posStats.volume,
    isTreeLike: assembly.isTreeLike,
    impactMaterial: assembly.impactMaterial,
  };
  const negAssembly: VisualAssembly = {
    components: negComponents,
    min: negStats.min,
    max: negStats.max,
    boundingRadius: negStats.boundingRadius,
    volume: negStats.volume,
    isTreeLike: assembly.isTreeLike,
    impactMaterial: assembly.impactMaterial,
  };

  // Validate minimum size & thickness BEFORE recentering/committing
  const posSpan = computeSpanAlongAxis(posAssembly, _localNormal);
  const negSpan = computeSpanAlongAxis(negAssembly, _localNormal);
  const { minVolume, minThickness } = CONFIG.slicer;

  if (
    posSpan < minThickness ||
    negSpan < minThickness ||
    posAssembly.volume < minVolume ||
    negAssembly.volume < minVolume
  ) {
    return null;
  }

  const positiveCentroidOffset = recenterAssembly(posAssembly);
  const negativeCentroidOffset = recenterAssembly(negAssembly);

  return {
    positive: posAssembly,
    positiveCentroidOffset,
    negative: negAssembly,
    negativeCentroidOffset,
    capWorldPoints,
    seamWorldSegments,
  };
}

function snapToPlane(v: VertexSample, localNormal: THREE.Vector3, d: number): VertexSample {
  return {
    ...v,
    px: v.px - localNormal.x * d,
    py: v.py - localNormal.y * d,
    pz: v.pz - localNormal.z * d,
  };
}

function emitOrientedSegment(
  v0: VertexSample,
  v1: VertexSample,
  v2: VertexSample,
  pA: VertexSample,
  pB: VertexSample,
  localNormal: THREE.Vector3,
  out: { ax: number; ay: number; az: number; bx: number; by: number; bz: number }[]
): void {
  const sx = pB.px - pA.px;
  const sy = pB.py - pA.py;
  const sz = pB.pz - pA.pz;
  if (sx * sx + sy * sy + sz * sz < 1e-11) return;

  // Triangle outward normal
  const e1x = v1.px - v0.px;
  const e1y = v1.py - v0.py;
  const e1z = v1.pz - v0.pz;
  const e2x = v2.px - v0.px;
  const e2y = v2.py - v0.py;
  const e2z = v2.pz - v0.pz;
  const tnx = e1y * e2z - e1z * e2y;
  const tny = e1z * e2x - e1x * e2z;
  const tnz = e1x * e2y - e1y * e2x;

  // Orient so (seg × localNormal) · triNormal > 0 (CCW around +localNormal)
  const cx = sy * localNormal.z - sz * localNormal.y;
  const cy = sz * localNormal.x - sx * localNormal.z;
  const cz = sx * localNormal.y - sy * localNormal.x;
  const orient = cx * tnx + cy * tny + cz * tnz;

  if (orient >= 0) {
    out.push({ ax: pA.px, ay: pA.py, az: pA.pz, bx: pB.px, by: pB.py, bz: pB.pz });
  } else {
    out.push({ ax: pB.px, ay: pB.py, az: pB.pz, bx: pA.px, by: pA.py, bz: pA.pz });
  }
}

export function checkAssemblySegmentIntersection(
  assembly: VisualAssembly,
  bodyPos: THREE.Vector3,
  bodyQuat: THREE.Quaternion,
  worldNormal: THREE.Vector3,
  worldOffset: number,
  camPos: THREE.Vector3,
  camForward: THREE.Vector3,
  viewProjMatrix: THREE.Matrix4,
  screenAx: number,
  screenAy: number,
  screenBx: number,
  screenBy: number,
  viewportW: number,
  viewportH: number,
  maxRange: number,
  tolerancePx: number
): AssemblyIntersectionCheck {
  const centerPlaneDist = Math.abs(worldNormal.dot(bodyPos) - worldOffset);
  if (centerPlaneDist > assembly.boundingRadius + 0.02) {
    return { intersects: false, fullyWithinSegment: false, partialHit: false, worldPoints: [] };
  }

  _e1.subVectors(bodyPos, camPos);
  const forwardDist = _e1.dot(camForward);
  if (forwardDist < -assembly.boundingRadius || _e1.length() > maxRange + assembly.boundingRadius) {
    return { intersects: false, fullyWithinSegment: false, partialHit: false, worldPoints: [] };
  }

  _invQuat.copy(bodyQuat).invert();
  _localNormal.copy(worldNormal).applyQuaternion(_invQuat).normalize();
  _planePoint.copy(worldNormal).multiplyScalar(worldOffset).sub(bodyPos).applyQuaternion(_invQuat);
  const localOffset = _localNormal.dot(_planePoint);
  const eps = 1e-5 * Math.max(1, assembly.boundingRadius);

  const wholeRange = getAabbPlaneRange(assembly.min, assembly.max, _localNormal, localOffset);
  if (wholeRange.minD > eps || wholeRange.maxD < -eps) {
    return { intersects: false, fullyWithinSegment: false, partialHit: false, worldPoints: [] };
  }

  const worldPoints: THREE.Vector3[] = [];
  const tolSq = 0.02 * 0.02;

  for (const comp of assembly.components) {
    if (comp.triCount === 0) continue;
    const cRange = getAabbPlaneRange(comp.min, comp.max, _localNormal, localOffset);
    if (cRange.minD > eps || cRange.maxD < -eps) continue;

    const pos = comp.positions;
    for (let t = 0; t < comp.triCount; t++) {
      const b0 = t * 9;
      const ax = pos[b0], ay = pos[b0 + 1], az = pos[b0 + 2];
      const bx = pos[b0 + 3], by = pos[b0 + 4], bz = pos[b0 + 5];
      const cx = pos[b0 + 6], cy = pos[b0 + 7], cz = pos[b0 + 8];

      const d0 = _localNormal.x * ax + _localNormal.y * ay + _localNormal.z * az - localOffset;
      const d1 = _localNormal.x * bx + _localNormal.y * by + _localNormal.z * bz - localOffset;
      const d2 = _localNormal.x * cx + _localNormal.y * cy + _localNormal.z * cz - localOffset;

      if ((d0 > eps && d1 > eps && d2 > eps) || (d0 < -eps && d1 < -eps && d2 < -eps)) {
        continue;
      }

      const pts = [
        [ax, ay, az, d0],
        [bx, by, bz, d1],
        [cx, cy, cz, d2],
      ];
      for (let i = 0; i < 3; i++) {
        const [xA, yA, zA, da] = pts[i];
        const [xB, yB, zB, db] = pts[(i + 1) % 3];
        if (Math.abs(da) <= eps) {
          _tmpWorld.set(xA, yA, zA).applyQuaternion(bodyQuat).add(bodyPos);
          if (!worldPoints.some((p) => p.distanceToSquared(_tmpWorld) < tolSq)) {
            worldPoints.push(_tmpWorld.clone());
          }
        }
        if ((da > eps && db < -eps) || (da < -eps && db > eps)) {
          const frac = da / (da - db);
          _tmpWorld
            .set(xA + (xB - xA) * frac, yA + (yB - yA) * frac, zA + (zB - zA) * frac)
            .applyQuaternion(bodyQuat)
            .add(bodyPos);
          if (!worldPoints.some((p) => p.distanceToSquared(_tmpWorld) < tolSq)) {
            worldPoints.push(_tmpWorld.clone());
          }
        }
      }
      if (worldPoints.length > 64) break;
    }
    if (worldPoints.length > 64) break;
  }

  if (worldPoints.length < 2) {
    return { intersects: false, fullyWithinSegment: false, partialHit: false, worldPoints: [] };
  }

  const segDx = screenBx - screenAx;
  const segDy = screenBy - screenAy;
  const segLen = Math.hypot(segDx, segDy);
  if (segLen < 1e-3) {
    return { intersects: false, fullyWithinSegment: false, partialHit: false, worldPoints: [] };
  }
  const ux = segDx / segLen;
  const uy = segDy / segLen;

  let insideCount = 0;
  let anyInside = false;

  for (const wp of worldPoints) {
    if (wp.distanceTo(camPos) > maxRange) {
      continue;
    }

    _proj.set(wp.x, wp.y, wp.z, 1).applyMatrix4(viewProjMatrix);
    if (_proj.w <= 0.05) {
      continue;
    }

    const ndcX = _proj.x / _proj.w;
    const ndcY = _proj.y / _proj.w;
    const sx = (ndcX * 0.5 + 0.5) * viewportW;
    const sy = (-ndcY * 0.5 + 0.5) * viewportH;

    const dx = sx - screenAx;
    const dy = sy - screenAy;
    const scalarProj = dx * ux + dy * uy;
    const perpDist = Math.abs(-dx * uy + dy * ux);

    if (
      scalarProj >= -tolerancePx &&
      scalarProj <= segLen + tolerancePx &&
      perpDist <= tolerancePx * 3
    ) {
      anyInside = true;
      insideCount++;
    }
  }

  // Require all intersection points within segment (or >= 85% for dense curved meshes)
  const fullyWithinSegment = insideCount === worldPoints.length || insideCount / worldPoints.length >= 0.9;

  return {
    intersects: true,
    fullyWithinSegment,
    partialHit: anyInside && !fullyWithinSegment,
    worldPoints,
  };
}
