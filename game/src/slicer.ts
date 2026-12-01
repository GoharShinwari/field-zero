import * as THREE from 'three';
import { CONFIG } from './config';
import { getInteriorMaterialId } from './materials';

export interface PolyFace {
  vertices: THREE.Vector3[];
  normal: THREE.Vector3;
  materialId: number;
}

export interface ConvexPolyhedron {
  faces: PolyFace[];
  uniqueVertices: THREE.Vector3[];
  volume: number;
  minExtent: number;
  boundingRadius: number;
}

export interface SliceResult {
  positive: ConvexPolyhedron;
  positiveCentroidOffset: THREE.Vector3;
  negative: ConvexPolyhedron;
  negativeCentroidOffset: THREE.Vector3;
  capWorldPoints: THREE.Vector3[];
}

export interface PlaneIntersectionCheck {
  intersects: boolean;
  fullyWithinSegment: boolean;
  partialHit: boolean;
  worldPoints: THREE.Vector3[];
}

const _v0 = new THREE.Vector3();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _e1 = new THREE.Vector3();
const _e2 = new THREE.Vector3();
const _cross = new THREE.Vector3();
const _invQuat = new THREE.Quaternion();
const _localNormal = new THREE.Vector3();
const _planePoint = new THREE.Vector3();
const _tmpWorld = new THREE.Vector3();
const _proj = new THREE.Vector4();

function computeFaceNormal(verts: THREE.Vector3[]): THREE.Vector3 {
  const n = new THREE.Vector3();
  for (let i = 0; i < verts.length; i++) {
    const curr = verts[i];
    const next = verts[(i + 1) % verts.length];
    n.x += (curr.y - next.y) * (curr.z + next.z);
    n.y += (curr.z - next.z) * (curr.x + next.x);
    n.z += (curr.x - next.x) * (curr.y + next.y);
  }
  const len = n.length();
  if (len > 1e-10) {
    n.divideScalar(len);
  }
  return n;
}

function cleanPolygonLoop(verts: THREE.Vector3[], minEdgeSq = 1e-10): THREE.Vector3[] {
  if (verts.length < 3) return [];

  const deduped: THREE.Vector3[] = [];
  for (let i = 0; i < verts.length; i++) {
    const v = verts[i];
    if (deduped.length === 0 || v.distanceToSquared(deduped[deduped.length - 1]) > minEdgeSq) {
      deduped.push(v);
    }
  }
  if (deduped.length > 1 && deduped[0].distanceToSquared(deduped[deduped.length - 1]) <= minEdgeSq) {
    deduped.pop();
  }
  if (deduped.length < 3) return [];

  // Remove collinear vertices
  const result: THREE.Vector3[] = [];
  const count = deduped.length;
  for (let i = 0; i < count; i++) {
    const prev = deduped[(i - 1 + count) % count];
    const curr = deduped[i];
    const next = deduped[(i + 1) % count];
    _e1.subVectors(curr, prev);
    _e2.subVectors(next, curr);
    const lenSq1 = _e1.lengthSq();
    const lenSq2 = _e2.lengthSq();
    if (lenSq1 <= minEdgeSq || lenSq2 <= minEdgeSq) continue;
    _cross.crossVectors(_e1, _e2);
    if (_cross.lengthSq() > 1e-10 * lenSq1 * lenSq2) {
      result.push(curr);
    }
  }
  return result.length >= 3 ? result : [];
}

function computePolygonArea(verts: THREE.Vector3[]): number {
  if (verts.length < 3) return 0;
  const origin = verts[0];
  let areaSum = 0;
  const accum = new THREE.Vector3();
  for (let i = 1; i < verts.length - 1; i++) {
    _e1.subVectors(verts[i], origin);
    _e2.subVectors(verts[i + 1], origin);
    _cross.crossVectors(_e1, _e2);
    accum.add(_cross);
  }
  areaSum = accum.length() * 0.5;
  return areaSum;
}

export function computeVolumeAndCentroid(faces: PolyFace[]): { volume: number; centroid: THREE.Vector3 } {
  // Reference point near average vertex for numerical stability
  const ref = new THREE.Vector3();
  let vertCount = 0;
  for (const face of faces) {
    for (const v of face.vertices) {
      ref.add(v);
      vertCount++;
    }
  }
  if (vertCount === 0) {
    return { volume: 0, centroid: new THREE.Vector3() };
  }
  ref.divideScalar(vertCount);

  let signedVolume = 0;
  const weightedCentroid = new THREE.Vector3();

  for (const face of faces) {
    const verts = face.vertices;
    if (verts.length < 3) continue;
    _v0.subVectors(verts[0], ref);
    for (let i = 1; i < verts.length - 1; i++) {
      _v1.subVectors(verts[i], ref);
      _v2.subVectors(verts[i + 1], ref);
      _cross.crossVectors(_v1, _v2);
      const tetVol = _v0.dot(_cross) / 6;
      signedVolume += tetVol;
      weightedCentroid.x += tetVol * (_v0.x + _v1.x + _v2.x) * 0.25;
      weightedCentroid.y += tetVol * (_v0.y + _v1.y + _v2.y) * 0.25;
      weightedCentroid.z += tetVol * (_v0.z + _v1.z + _v2.z) * 0.25;
    }
  }

  if (!Number.isFinite(signedVolume) || Math.abs(signedVolume) < 1e-12) {
    return { volume: 0, centroid: ref };
  }

  const centroid = weightedCentroid.divideScalar(signedVolume).add(ref);
  return { volume: signedVolume, centroid };
}

function collectUniqueVertices(faces: PolyFace[], tol = 1e-4): THREE.Vector3[] {
  const unique: THREE.Vector3[] = [];
  const tolSq = tol * tol;
  for (const face of faces) {
    for (const v of face.vertices) {
      let found = false;
      for (let i = 0; i < unique.length; i++) {
        if (unique[i].distanceToSquared(v) <= tolSq) {
          found = true;
          break;
        }
      }
      if (!found) {
        unique.push(v.clone());
      }
    }
  }
  return unique;
}

function computeMinExtentAndRadius(
  faces: PolyFace[],
  uniqueVertices: THREE.Vector3[]
): { minExtent: number; boundingRadius: number } {
  let maxDistSq = 0;
  for (const v of uniqueVertices) {
    const dSq = v.lengthSq();
    if (dSq > maxDistSq) maxDistSq = dSq;
  }

  let minExtent = Infinity;
  for (const face of faces) {
    const n = face.normal;
    let minProj = Infinity;
    let maxProj = -Infinity;
    for (const v of uniqueVertices) {
      const p = n.dot(v);
      if (p < minProj) minProj = p;
      if (p > maxProj) maxProj = p;
    }
    const span = maxProj - minProj;
    if (span < minExtent) minExtent = span;
  }

  return {
    minExtent: Number.isFinite(minExtent) ? minExtent : 0,
    boundingRadius: Math.sqrt(maxDistSq),
  };
}

export function finalizePolyhedron(
  faces: PolyFace[],
  recenter = true
): { poly: ConvexPolyhedron; centroidOffset: THREE.Vector3 } | null {
  if (faces.length < 4) return null;

  const { volume, centroid } = computeVolumeAndCentroid(faces);
  if (!Number.isFinite(volume) || volume <= 1e-8) return null;

  const centroidOffset = recenter ? centroid.clone() : new THREE.Vector3();
  const finalFaces: PolyFace[] = faces.map((f) => {
    const shifted = recenter
      ? f.vertices.map((v) => v.clone().sub(centroidOffset))
      : f.vertices.map((v) => v.clone());
    const normal = computeFaceNormal(shifted);
    return {
      vertices: shifted,
      normal,
      materialId: f.materialId,
    };
  });

  const uniqueVertices = collectUniqueVertices(finalFaces);
  if (uniqueVertices.length < 4) return null;

  const { minExtent, boundingRadius } = computeMinExtentAndRadius(finalFaces, uniqueVertices);
  if (!Number.isFinite(minExtent) || !Number.isFinite(boundingRadius)) return null;

  return {
    poly: {
      faces: finalFaces,
      uniqueVertices,
      volume,
      minExtent,
      boundingRadius,
    },
    centroidOffset,
  };
}

export function buildBufferGeometry(poly: ConvexPolyhedron): THREE.BufferGeometry {
  // Group triangles by materialId
  const buckets = new Map<
    number,
    { positions: number[]; normals: number[]; uvs: number[] }
  >();

  const refAxisX = new THREE.Vector3(1, 0, 0);
  const refAxisZ = new THREE.Vector3(0, 0, 1);
  const uAxis = new THREE.Vector3();
  const vAxis = new THREE.Vector3();

  for (const face of poly.faces) {
    const verts = face.vertices;
    if (verts.length < 3) continue;

    let bucket = buckets.get(face.materialId);
    if (!bucket) {
      bucket = { positions: [], normals: [], uvs: [] };
      buckets.set(face.materialId, bucket);
    }

    const n = face.normal;
    // Planar UV axes aligned with face normal
    const fallback = Math.abs(n.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : refAxisX;
    uAxis.crossVectors(fallback, n);
    if (uAxis.lengthSq() < 1e-6) {
      uAxis.crossVectors(refAxisZ, n);
    }
    uAxis.normalize();
    vAxis.crossVectors(n, uAxis).normalize();

    const a = verts[0];
    const au = a.dot(uAxis) * 0.5;
    const av = a.dot(vAxis) * 0.5;

    for (let i = 1; i < verts.length - 1; i++) {
      const b = verts[i];
      const c = verts[i + 1];

      bucket.positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
      bucket.normals.push(n.x, n.y, n.z, n.x, n.y, n.z, n.x, n.y, n.z);
      bucket.uvs.push(
        au,
        av,
        b.dot(uAxis) * 0.5,
        b.dot(vAxis) * 0.5,
        c.dot(uAxis) * 0.5,
        c.dot(vAxis) * 0.5
      );
    }
  }

  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const geometry = new THREE.BufferGeometry();

  let vertexCursor = 0;
  const sortedMatIds = Array.from(buckets.keys()).sort((a, b) => a - b);
  for (const matId of sortedMatIds) {
    const b = buckets.get(matId)!;
    const count = b.positions.length / 3;
    for (let i = 0; i < b.positions.length; i++) {
      positions.push(b.positions[i]);
      normals.push(b.normals[i]);
    }
    for (let i = 0; i < b.uvs.length; i++) {
      uvs.push(b.uvs[i]);
    }
    geometry.addGroup(vertexCursor, count, matId);
    vertexCursor += count;
  }

  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.computeBoundingSphere();
  geometry.computeBoundingBox();

  return geometry;
}

export function slicePolyhedron(
  poly: ConvexPolyhedron,
  bodyPos: THREE.Vector3,
  bodyQuat: THREE.Quaternion,
  worldNormal: THREE.Vector3,
  worldOffset: number
): SliceResult | null {
  _invQuat.copy(bodyQuat).invert();
  _localNormal.copy(worldNormal).applyQuaternion(_invQuat).normalize();
  _planePoint.copy(worldNormal).multiplyScalar(worldOffset).sub(bodyPos).applyQuaternion(_invQuat);
  const localOffset = _localNormal.dot(_planePoint);

  const eps = 1e-5 * Math.max(1, poly.boundingRadius);

  // Quick all-on-one-side check across unique vertices
  let posCount = 0;
  let negCount = 0;
  for (const v of poly.uniqueVertices) {
    const d = _localNormal.dot(v) - localOffset;
    if (d > eps) posCount++;
    else if (d < -eps) negCount++;
  }
  if (posCount === 0 || negCount === 0) return null;

  const posFaces: PolyFace[] = [];
  const negFaces: PolyFace[] = [];
  const rawCapPoints: THREE.Vector3[] = [];
  let dominantMatId = poly.faces[0]?.materialId ?? 0;

  for (const face of poly.faces) {
    dominantMatId = face.materialId;
    const verts = face.vertices;
    const nVerts = verts.length;
    if (nVerts < 3) continue;

    const posLoop: THREE.Vector3[] = [];
    const negLoop: THREE.Vector3[] = [];

    for (let i = 0; i < nVerts; i++) {
      const a = verts[i];
      const b = verts[(i + 1) % nVerts];
      const dA = _localNormal.dot(a) - localOffset;
      const dB = _localNormal.dot(b) - localOffset;

      const sideA = dA > eps ? 1 : dA < -eps ? -1 : 0;
      const sideB = dB > eps ? 1 : dB < -eps ? -1 : 0;

      if (sideA >= 0) {
        const ptA =
          sideA === 0
            ? a.clone().addScaledVector(_localNormal, -dA)
            : a.clone();
        posLoop.push(ptA);
        if (sideA === 0) rawCapPoints.push(ptA.clone());
      }
      if (sideA <= 0) {
        const ptA =
          sideA === 0
            ? a.clone().addScaledVector(_localNormal, -dA)
            : a.clone();
        negLoop.push(ptA);
        if (sideA === 0) rawCapPoints.push(ptA.clone());
      }

      if ((sideA > 0 && sideB < 0) || (sideA < 0 && sideB > 0)) {
        const t = dA / (dA - dB);
        const inter = new THREE.Vector3().lerpVectors(a, b, t);
        // Snap exactly onto plane
        const dInt = _localNormal.dot(inter) - localOffset;
        inter.addScaledVector(_localNormal, -dInt);

        posLoop.push(inter.clone());
        negLoop.push(inter.clone());
        rawCapPoints.push(inter.clone());
      }
    }

    const cleanPos = cleanPolygonLoop(posLoop);
    if (cleanPos.length >= 3 && computePolygonArea(cleanPos) > 1e-7) {
      posFaces.push({
        vertices: cleanPos,
        normal: face.normal.clone(),
        materialId: face.materialId,
      });
    }

    const cleanNeg = cleanPolygonLoop(negLoop);
    if (cleanNeg.length >= 3 && computePolygonArea(cleanNeg) > 1e-7) {
      negFaces.push({
        vertices: cleanNeg,
        normal: face.normal.clone(),
        materialId: face.materialId,
      });
    }
  }

  // Deduplicate cap points
  const capTolSq = 1e-4 * 1e-4;
  const capPoints: THREE.Vector3[] = [];
  for (const p of rawCapPoints) {
    let dup = false;
    for (let i = 0; i < capPoints.length; i++) {
      if (capPoints[i].distanceToSquared(p) <= capTolSq) {
        dup = true;
        break;
      }
    }
    if (!dup) capPoints.push(p);
  }

  if (capPoints.length < 3) return null;

  // Sort cap points around centroid in orthonormal plane basis
  const capCentroid = new THREE.Vector3();
  for (const p of capPoints) capCentroid.add(p);
  capCentroid.divideScalar(capPoints.length);

  const refAxis =
    Math.abs(_localNormal.y) < 0.9
      ? new THREE.Vector3(0, 1, 0)
      : new THREE.Vector3(1, 0, 0);
  const uAxis = new THREE.Vector3().crossVectors(refAxis, _localNormal).normalize();
  const vAxis = new THREE.Vector3().crossVectors(_localNormal, uAxis).normalize();

  capPoints.sort((a, b) => {
    const daX = a.x - capCentroid.x;
    const daY = a.y - capCentroid.y;
    const daZ = a.z - capCentroid.z;
    const dbX = b.x - capCentroid.x;
    const dbY = b.y - capCentroid.y;
    const dbZ = b.z - capCentroid.z;
    const angA = Math.atan2(
      daX * vAxis.x + daY * vAxis.y + daZ * vAxis.z,
      daX * uAxis.x + daY * uAxis.y + daZ * uAxis.z
    );
    const angB = Math.atan2(
      dbX * vAxis.x + dbY * vAxis.y + dbZ * vAxis.z,
      dbX * uAxis.x + dbY * uAxis.y + dbZ * uAxis.z
    );
    return angA - angB;
  });

  const cleanCap = cleanPolygonLoop(capPoints, 1e-8);
  if (cleanCap.length < 3) return null;

  const capArea = computePolygonArea(cleanCap);
  if (capArea < 1e-6) return null;

  // Verify winding of cleanCap: cross(e1, e2) dot _localNormal > 0 means outward normal is +_localNormal
  const capNormal = computeFaceNormal(cleanCap);
  const alignedWithLocalNormal = capNormal.dot(_localNormal) >= 0;

  const negCapVerts = alignedWithLocalNormal
    ? cleanCap.map((v) => v.clone())
    : cleanCap.slice().reverse().map((v) => v.clone());
  const posCapVerts = alignedWithLocalNormal
    ? cleanCap.slice().reverse().map((v) => v.clone())
    : cleanCap.map((v) => v.clone());

  const interiorMatId = getInteriorMaterialId(dominantMatId);

  posFaces.push({
    vertices: posCapVerts,
    normal: _localNormal.clone().negate(),
    materialId: interiorMatId,
  });
  negFaces.push({
    vertices: negCapVerts,
    normal: _localNormal.clone(),
    materialId: interiorMatId,
  });

  const posFinal = finalizePolyhedron(posFaces, true);
  const negFinal = finalizePolyhedron(negFaces, true);
  if (!posFinal || !negFinal) return null;

  const { minVolume, minThickness, volumeConservationTol } = CONFIG.slicer;
  if (
    posFinal.poly.volume < minVolume ||
    negFinal.poly.volume < minVolume ||
    posFinal.poly.minExtent < minThickness ||
    negFinal.poly.minExtent < minThickness
  ) {
    return null;
  }

  const volSum = posFinal.poly.volume + negFinal.poly.volume;
  const relErr = Math.abs(volSum - poly.volume) / Math.max(poly.volume, 1e-6);
  if (relErr > volumeConservationTol) {
    return null;
  }

  // Transform cap points to world space for seam / dust VFX
  const capWorldPoints = cleanCap.map((p) => p.clone().applyQuaternion(bodyQuat).add(bodyPos));

  return {
    positive: posFinal.poly,
    positiveCentroidOffset: posFinal.centroidOffset,
    negative: negFinal.poly,
    negativeCentroidOffset: negFinal.centroidOffset,
    capWorldPoints,
  };
}

export function checkPlaneSegmentIntersection(
  poly: ConvexPolyhedron,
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
): PlaneIntersectionCheck {
  // Broadphase plane distance
  const centerPlaneDist = Math.abs(worldNormal.dot(bodyPos) - worldOffset);
  if (centerPlaneDist > poly.boundingRadius + 0.01) {
    return { intersects: false, fullyWithinSegment: false, partialHit: false, worldPoints: [] };
  }

  // Broadphase forward/range check
  _e1.subVectors(bodyPos, camPos);
  const forwardDist = _e1.dot(camForward);
  if (forwardDist < -poly.boundingRadius || _e1.length() > maxRange + poly.boundingRadius) {
    return { intersects: false, fullyWithinSegment: false, partialHit: false, worldPoints: [] };
  }

  // Find plane intersection points in local space
  _invQuat.copy(bodyQuat).invert();
  _localNormal.copy(worldNormal).applyQuaternion(_invQuat).normalize();
  _planePoint.copy(worldNormal).multiplyScalar(worldOffset).sub(bodyPos).applyQuaternion(_invQuat);
  const localOffset = _localNormal.dot(_planePoint);
  const eps = 1e-5 * Math.max(1, poly.boundingRadius);

  let posCount = 0;
  let negCount = 0;
  for (const v of poly.uniqueVertices) {
    const d = _localNormal.dot(v) - localOffset;
    if (d > eps) posCount++;
    else if (d < -eps) negCount++;
  }
  if (posCount === 0 || negCount === 0) {
    return { intersects: false, fullyWithinSegment: false, partialHit: false, worldPoints: [] };
  }

  const worldPoints: THREE.Vector3[] = [];
  const tolSq = 1e-6;

  for (const face of poly.faces) {
    const verts = face.vertices;
    for (let i = 0; i < verts.length; i++) {
      const a = verts[i];
      const b = verts[(i + 1) % verts.length];
      const dA = _localNormal.dot(a) - localOffset;
      const dB = _localNormal.dot(b) - localOffset;

      if (Math.abs(dA) <= eps) {
        _tmpWorld.copy(a).applyQuaternion(bodyQuat).add(bodyPos);
        if (!worldPoints.some((p) => p.distanceToSquared(_tmpWorld) < tolSq)) {
          worldPoints.push(_tmpWorld.clone());
        }
      }
      if ((dA > eps && dB < -eps) || (dA < -eps && dB > eps)) {
        const t = dA / (dA - dB);
        _tmpWorld.lerpVectors(a, b, t).applyQuaternion(bodyQuat).add(bodyPos);
        if (!worldPoints.some((p) => p.distanceToSquared(_tmpWorld) < tolSq)) {
          worldPoints.push(_tmpWorld.clone());
        }
      }
    }
  }

  if (worldPoints.length < 3) {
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

  let allInside = true;
  let anyInside = false;

  for (const wp of worldPoints) {
    if (wp.distanceTo(camPos) > maxRange) {
      allInside = false;
      continue;
    }

    _proj.set(wp.x, wp.y, wp.z, 1).applyMatrix4(viewProjMatrix);
    if (_proj.w <= 0.05) {
      allInside = false;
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
    } else {
      allInside = false;
    }
  }

  return {
    intersects: true,
    fullyWithinSegment: allInside,
    partialHit: anyInside && !allInside,
    worldPoints,
  };
}

// ============================================================
// Primitive Convex Polyhedron Builders
// ============================================================

export function createBoxPoly(width: number, height: number, depth: number, materialId: number): ConvexPolyhedron {
  const hx = width * 0.5;
  const hy = height * 0.5;
  const hz = depth * 0.5;

  const p000 = new THREE.Vector3(-hx, -hy, -hz);
  const p100 = new THREE.Vector3(hx, -hy, -hz);
  const p110 = new THREE.Vector3(hx, hy, -hz);
  const p010 = new THREE.Vector3(-hx, hy, -hz);
  const p001 = new THREE.Vector3(-hx, -hy, hz);
  const p101 = new THREE.Vector3(hx, -hy, hz);
  const p111 = new THREE.Vector3(hx, hy, hz);
  const p011 = new THREE.Vector3(-hx, hy, hz);

  // Outward CCW faces
  const faces: PolyFace[] = [
    { vertices: [p001.clone(), p101.clone(), p111.clone(), p011.clone()], normal: new THREE.Vector3(0, 0, 1), materialId }, // +Z
    { vertices: [p100.clone(), p000.clone(), p010.clone(), p110.clone()], normal: new THREE.Vector3(0, 0, -1), materialId }, // -Z
    { vertices: [p101.clone(), p100.clone(), p110.clone(), p111.clone()], normal: new THREE.Vector3(1, 0, 0), materialId }, // +X
    { vertices: [p000.clone(), p001.clone(), p011.clone(), p010.clone()], normal: new THREE.Vector3(-1, 0, 0), materialId }, // -X
    { vertices: [p011.clone(), p111.clone(), p110.clone(), p010.clone()], normal: new THREE.Vector3(0, 1, 0), materialId }, // +Y
    { vertices: [p000.clone(), p100.clone(), p101.clone(), p001.clone()], normal: new THREE.Vector3(0, -1, 0), materialId }, // -Y
  ];

  return finalizePolyhedron(faces, false)!.poly;
}

export function createPrismPoly(
  radius: number,
  height: number,
  sides: number,
  materialId: number,
  topScale = 1
): ConvexPolyhedron {
  const hy = height * 0.5;
  const topRing: THREE.Vector3[] = [];
  const botRing: THREE.Vector3[] = [];

  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2;
    const x = Math.cos(a) * radius;
    const z = Math.sin(a) * radius;
    // CCW around +Y when looking down is decreasing angle in X-Z right-handed coords
    topRing.push(new THREE.Vector3(x * topScale, hy, -z * topScale));
    botRing.push(new THREE.Vector3(x, -hy, -z));
  }

  const faces: PolyFace[] = [];
  // Top face (+Y)
  faces.push({
    vertices: topRing.map((v) => v.clone()),
    normal: new THREE.Vector3(0, 1, 0),
    materialId,
  });
  // Bottom face (-Y)
  faces.push({
    vertices: botRing.slice().reverse().map((v) => v.clone()),
    normal: new THREE.Vector3(0, -1, 0),
    materialId,
  });

  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides;
    const verts = [
      botRing[i].clone(),
      botRing[next].clone(),
      topRing[next].clone(),
      topRing[i].clone(),
    ];
    faces.push({
      vertices: verts,
      normal: computeFaceNormal(verts),
      materialId,
    });
  }

  return finalizePolyhedron(faces, false)!.poly;
}

export function createWedgePoly(
  width: number,
  height: number,
  depth: number,
  materialId: number
): ConvexPolyhedron {
  // Right triangular prism ramp rising along -Z (high at -Z, edge at +Z)
  const hx = width * 0.5;
  const hy = height * 0.5;
  const hz = depth * 0.5;

  const blf = new THREE.Vector3(-hx, -hy, hz);
  const brf = new THREE.Vector3(hx, -hy, hz);
  const blb = new THREE.Vector3(-hx, -hy, -hz);
  const brb = new THREE.Vector3(hx, -hy, -hz);
  const tlb = new THREE.Vector3(-hx, hy, -hz);
  const trb = new THREE.Vector3(hx, hy, -hz);

  const rawFaces: PolyFace[] = [
    // Bottom (-Y)
    { vertices: [blb.clone(), brb.clone(), brf.clone(), blf.clone()], normal: new THREE.Vector3(0, -1, 0), materialId },
    // Back (-Z)
    { vertices: [brb.clone(), blb.clone(), tlb.clone(), trb.clone()], normal: new THREE.Vector3(0, 0, -1), materialId },
    // Sloped top (+Y/+Z)
    { vertices: [blf.clone(), brf.clone(), trb.clone(), tlb.clone()], normal: new THREE.Vector3(), materialId },
    // Left (-X)
    { vertices: [blb.clone(), blf.clone(), tlb.clone()], normal: new THREE.Vector3(-1, 0, 0), materialId },
    // Right (+X)
    { vertices: [brf.clone(), brb.clone(), trb.clone()], normal: new THREE.Vector3(1, 0, 0), materialId },
  ];

  for (const f of rawFaces) {
    f.normal = computeFaceNormal(f.vertices);
  }

  return finalizePolyhedron(rawFaces, true)!.poly;
}

export function createSlopedBoxPoly(width: number, thickness: number, depth: number, rise: number,
  materialId: number): ConvexPolyhedron {
  const box = createBoxPoly(width, thickness, depth, materialId);
  for (const face of box.faces) for (const vertex of face.vertices) vertex.y -= vertex.z * rise / depth;
  return finalizePolyhedron(box.faces, false)!.poly;
}

export function createBoulderPoly(
  radius: number,
  materialId: number,
  seed = 7
): ConvexPolyhedron {
  // Low-poly convex faceted boulder derived from octahedron/icosahedron vertices
  // scaled slightly per-axis and sliced/constructed via regular icosahedron faces
  const phi = (1 + Math.sqrt(5)) / 2;
  const rawVerts = [
    [-1, phi, 0], [1, phi, 0], [-1, -phi, 0], [1, -phi, 0],
    [0, -1, phi], [0, 1, phi], [0, -1, -phi], [0, 1, -phi],
    [phi, 0, -1], [phi, 0, 1], [-phi, 0, -1], [-phi, 0, 1],
  ];

  // Deterministic gentle organic aspect ratio (preserves convexity since linear scale!)
  const sx = 1.08 + ((seed * 17) % 5) * 0.04;
  const sy = 0.78 + ((seed * 11) % 4) * 0.04;
  const sz = 0.96 + ((seed * 23) % 5) * 0.04;

  const verts = rawVerts.map(([x, y, z]) => {
    const v = new THREE.Vector3(x, y, z).normalize();
    return new THREE.Vector3(v.x * radius * sx, v.y * radius * sy, v.z * radius * sz);
  });

  const triIndices: [number, number, number][] = [
    [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
    [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
    [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
  ];

  const faces: PolyFace[] = triIndices.map(([a, b, c]) => {
    const tri = [verts[a].clone(), verts[b].clone(), verts[c].clone()];
    return {
      vertices: tri,
      normal: computeFaceNormal(tri),
      materialId,
    };
  });

  return finalizePolyhedron(faces, true)!.poly;
}
