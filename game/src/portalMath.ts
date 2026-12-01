import * as THREE from 'three';

export interface PortalFrame {
  center: THREE.Vector3;
  quaternion: THREE.Quaternion;
  matrix: THREE.Matrix4;
  invMatrix: THREE.Matrix4;
  right: THREE.Vector3;
  up: THREE.Vector3;
  normal: THREE.Vector3;
  rx: number;
  ry: number;
}

const WORLD_UP = new THREE.Vector3(0, 1, 0);
const WORLD_FALLBACK_FWD = new THREE.Vector3(0, 0, -1);
const WORLD_FALLBACK_RIGHT = new THREE.Vector3(1, 0, 0);
const FLIP_Y_MATRIX = new THREE.Matrix4().makeRotationY(Math.PI);
const FLIP_Y_QUAT = new THREE.Quaternion().setFromAxisAngle(WORLD_UP, Math.PI);

const _tmpRight = new THREE.Vector3();
const _tmpUp = new THREE.Vector3();
const _tmpNormal = new THREE.Vector3();
const _tmpMat = new THREE.Matrix4();
const _tmpQuat = new THREE.Quaternion();
const _tmpInvSrcQuat = new THREE.Quaternion();
const _tmpVec = new THREE.Vector3();
const _tmpHoriz = new THREE.Vector3();
const _tmpPlane = new THREE.Plane();
const _tmpClipVec = new THREE.Vector4();
const _tmpQ = new THREE.Vector4();

/**
 * Construct an orthonormal portal orientation quaternion whose local +Z is `normal`,
 * +X is `right`, and +Y is `up`, with optional roll around `normal`.
 */
export function buildPortalBasis(
  normal: THREE.Vector3,
  rollOffsetRad = 0,
  cameraForwardHint?: THREE.Vector3
): THREE.Quaternion {
  _tmpNormal.copy(normal);
  if (_tmpNormal.lengthSq() < 1e-8) {
    _tmpNormal.set(0, 0, 1);
  } else {
    _tmpNormal.normalize();
  }

  // Project world up onto the portal plane; if parallel (floor/ceiling), use camera forward.
  let refUp: THREE.Vector3 = WORLD_UP;
  if (Math.abs(_tmpNormal.dot(WORLD_UP)) > 0.96) {
    if (cameraForwardHint && cameraForwardHint.lengthSq() > 1e-6) {
      _tmpVec.copy(cameraForwardHint).normalize();
      // If camera forward also aligns closely with normal, use world -Z or +X.
      if (Math.abs(_tmpVec.dot(_tmpNormal)) < 0.96) {
        refUp = _tmpVec;
      } else {
        refUp = Math.abs(_tmpNormal.z) < 0.9 ? WORLD_FALLBACK_FWD : WORLD_FALLBACK_RIGHT;
      }
    } else {
      refUp = Math.abs(_tmpNormal.z) < 0.9 ? WORLD_FALLBACK_FWD : WORLD_FALLBACK_RIGHT;
    }
  }

  _tmpUp.copy(refUp).addScaledVector(_tmpNormal, -refUp.dot(_tmpNormal));
  if (_tmpUp.lengthSq() < 1e-8) {
    _tmpUp.set(1, 0, 0).cross(_tmpNormal);
  }
  _tmpUp.normalize();
  _tmpRight.crossVectors(_tmpUp, _tmpNormal).normalize();
  _tmpUp.crossVectors(_tmpNormal, _tmpRight).normalize();

  _tmpMat.makeBasis(_tmpRight, _tmpUp, _tmpNormal);
  const q = new THREE.Quaternion().setFromRotationMatrix(_tmpMat);
  if (Math.abs(rollOffsetRad) > 1e-6) {
    _tmpQuat.setFromAxisAngle(_tmpNormal, rollOffsetRad);
    q.premultiply(_tmpQuat).normalize();
  }
  return q;
}

export function createPortalFrame(
  center: THREE.Vector3,
  quaternion: THREE.Quaternion,
  rx: number,
  ry: number
): PortalFrame {
  const q = quaternion.clone().normalize();
  const matrix = new THREE.Matrix4().compose(center, q, new THREE.Vector3(1, 1, 1));
  const invMatrix = matrix.clone().invert();
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(q).normalize();
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q).normalize();
  const normal = new THREE.Vector3(0, 0, 1).applyQuaternion(q).normalize();
  return {
    center: center.clone(),
    quaternion: q,
    matrix,
    invMatrix,
    right,
    up,
    normal,
    rx,
    ry,
  };
}

/**
 * Single source of truth for crossing front-to-back from `src` to `dst`:
 * M = dst.matrix * Ry(pi) * inv(src.matrix)
 */
export function computePortalTransferMatrix(
  src: PortalFrame,
  dst: PortalFrame,
  out = new THREE.Matrix4(),
  flipY = true
): THREE.Matrix4 {
  if (flipY) {
    return out.copy(dst.matrix).multiply(FLIP_Y_MATRIX).multiply(src.invMatrix);
  }
  return out.copy(dst.matrix).multiply(src.invMatrix);
}

/**
 * Rotation-only quaternion for crossing from `src` to `dst`.
 */
export function computePortalTransferQuaternion(
  src: PortalFrame,
  dst: PortalFrame,
  out = new THREE.Quaternion(),
  flipY = true
): THREE.Quaternion {
  _tmpInvSrcQuat.copy(src.quaternion).invert();
  if (flipY) {
    return out.copy(dst.quaternion).multiply(FLIP_Y_QUAT).multiply(_tmpInvSrcQuat).normalize();
  }
  return out.copy(dst.quaternion).multiply(_tmpInvSrcQuat).normalize();
}

export function mapPointThroughPortal(
  point: THREE.Vector3,
  src: PortalFrame,
  dst: PortalFrame,
  out = new THREE.Vector3(),
  flipY = true
): THREE.Vector3 {
  computePortalTransferMatrix(src, dst, _tmpMat, flipY);
  return out.copy(point).applyMatrix4(_tmpMat);
}

export function mapDirectionThroughPortal(
  dirOrVel: THREE.Vector3,
  src: PortalFrame,
  dst: PortalFrame,
  out = new THREE.Vector3(),
  flipY = true
): THREE.Vector3 {
  computePortalTransferQuaternion(src, dst, _tmpQuat, flipY);
  return out.copy(dirOrVel).applyQuaternion(_tmpQuat);
}

export function mapQuaternionThroughPortal(
  bodyQuat: THREE.Quaternion,
  src: PortalFrame,
  dst: PortalFrame,
  out = new THREE.Quaternion(),
  flipY = true
): THREE.Quaternion {
  computePortalTransferQuaternion(src, dst, _tmpQuat, flipY);
  return out.copy(_tmpQuat).multiply(bodyQuat).normalize();
}

/**
 * Map a world-space camera matrix into the virtual camera matrix at `dst`
 * corresponding to viewing `src`.
 */
export function mapCameraMatrixThroughPortal(
  cameraWorldMatrix: THREE.Matrix4,
  src: PortalFrame,
  dst: PortalFrame,
  out = new THREE.Matrix4(),
  flipY = true
): THREE.Matrix4 {
  computePortalTransferMatrix(src, dst, _tmpMat, flipY);
  return out.copy(_tmpMat).multiply(cameraWorldMatrix);
}

/**
 * Transform player yaw/pitch cleanly for an upright capsule, handling floor/ceiling
 * near-vertical look without gimbal singularities, plus an optional comfort roll hint.
 */
export function mapPlayerViewAngles(
  yaw: number,
  pitch: number,
  src: PortalFrame,
  dst: PortalFrame,
  minPitch: number,
  maxPitch: number,
  flipY = true
): { yaw: number; pitch: number; rollHint: number } {
  const qM = computePortalTransferQuaternion(src, dst, new THREE.Quaternion(), flipY);
  const fwd = new THREE.Vector3(0, 0, -1).applyEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ'));
  const mappedFwd = fwd.clone().applyQuaternion(qM).normalize();

  const nextPitch = THREE.MathUtils.clamp(
    Math.asin(THREE.MathUtils.clamp(mappedFwd.y, -1, 1)),
    minPitch,
    maxPitch
  );

  let nextYaw = yaw;
  const horizLen = Math.hypot(mappedFwd.x, mappedFwd.z);
  if (horizLen > 1e-3) {
    nextYaw = Math.atan2(-mappedFwd.x, -mappedFwd.z);
  } else {
    _tmpHoriz.set(-Math.sin(yaw), 0, -Math.cos(yaw)).applyQuaternion(qM);
    if (Math.hypot(_tmpHoriz.x, _tmpHoriz.z) > 1e-3) {
      nextYaw = Math.atan2(-_tmpHoriz.x, -_tmpHoriz.z);
    } else {
      _tmpHoriz.copy(dst.up).applyQuaternion(qM);
      if (Math.hypot(_tmpHoriz.x, _tmpHoriz.z) > 1e-3) {
        nextYaw = Math.atan2(-_tmpHoriz.x, -_tmpHoriz.z);
      }
    }
  }

  // Optional brief horizon roll comfort hint when exit orientation tilts world up
  const mappedUp = WORLD_UP.clone().applyQuaternion(qM);
  const newRight = new THREE.Vector3(Math.cos(nextYaw), 0, -Math.sin(nextYaw));
  const rollHint = THREE.MathUtils.clamp(
    Math.atan2(mappedUp.dot(newRight), Math.max(0.2, mappedUp.dot(WORLD_UP))) * 0.45,
    -0.32,
    0.32
  );

  return { yaw: nextYaw, pitch: nextPitch, rollHint };
}

/**
 * Lengyel oblique near-plane projection matrix for clipping geometry behind `exitNormal`
 * at `exitCenter` in r170. Returns `null` if virtual camera is too close or on exit side.
 */
export function computeObliqueProjectionMatrix(
  baseProjection: THREE.Matrix4,
  virtualCameraMatrixWorldInverse: THREE.Matrix4,
  exitCenter: THREE.Vector3,
  exitNormal: THREE.Vector3,
  planeBackOffset = 0.015,
  clipBias = -0.004
): THREE.Matrix4 | null {
  _tmpVec.copy(exitCenter).addScaledVector(exitNormal, -planeBackOffset);
  _tmpPlane.setFromNormalAndCoplanarPoint(exitNormal, _tmpVec);
  _tmpPlane.applyMatrix4(virtualCameraMatrixWorldInverse);

  // Only valid when virtual camera is behind the exit plane looking through it (constant < -0.04)
  if (_tmpPlane.constant >= -0.04) {
    return null;
  }

  const out = baseProjection.clone();
  const m = out.elements;
  _tmpClipVec.set(_tmpPlane.normal.x, _tmpPlane.normal.y, _tmpPlane.normal.z, _tmpPlane.constant);

  _tmpQ.x = (Math.sign(_tmpClipVec.x) + m[8]) / m[0];
  _tmpQ.y = (Math.sign(_tmpClipVec.y) + m[9]) / m[5];
  _tmpQ.z = -1.0;
  _tmpQ.w = (1.0 + m[10]) / m[14];

  const dot = _tmpClipVec.dot(_tmpQ);
  if (Math.abs(dot) < 1e-6) return null;

  _tmpClipVec.multiplyScalar(2.0 / dot);
  m[2] = _tmpClipVec.x;
  m[6] = _tmpClipVec.y;
  m[10] = _tmpClipVec.z + 1.0 - clipBias;
  m[14] = _tmpClipVec.w;
  return out;
}

export function portalLocalPoint(
  worldPos: THREE.Vector3,
  portal: PortalFrame,
  out = new THREE.Vector3()
): THREE.Vector3 {
  return out.copy(worldPos).applyMatrix4(portal.invMatrix);
}

export function computeLocalSignedDistance(worldPos: THREE.Vector3, portal: PortalFrame): number {
  return _tmpVec.subVectors(worldPos, portal.center).dot(portal.normal);
}

export function isInsidePortalEllipse(
  localX: number,
  localY: number,
  rx: number,
  ry: number,
  extentX = 0,
  extentY = 0
): boolean {
  const availX = rx - extentX;
  const availY = ry - extentY;
  if (availX <= 0.04 || availY <= 0.04) return false;
  const nx = localX / availX;
  const ny = localY / availY;
  return nx * nx + ny * ny <= 1.0;
}
