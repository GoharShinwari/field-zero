import * as THREE from 'three';
import { CONFIG } from './config';
import { sliceVisualAssembly, VisualAssembly } from './meshSlicer';

interface Region {
  assembly: VisualAssembly;
  position: THREE.Vector3;
}

export interface FracturePiece extends Region {
  fixed: boolean;
  ejected?: boolean;
}

export interface ImpactFracture {
  pieces: FracturePiece[];
  through: boolean;
  severed: boolean;
  leavesMissingMatter?: boolean;
}

interface FractureRequest extends Region {
  rotation: THREE.Quaternion;
  fixed: boolean;
  anchored: boolean;
  trunkHit: boolean;
  direction: THREE.Vector3;
  center: THREE.Vector3;
  width: number;
  height: number;
  depth?: number;
}

const up = new THREE.Vector3(0, 1, 0);
const sliver = CONFIG.slicer.minThickness * 1.7;

function split(region: Region, rotation: THREE.Quaternion, normal: THREE.Vector3, offset: number) {
  const cut = sliceVisualAssembly(region.assembly, region.position, rotation, normal, offset, true);
  if (!cut) return null;
  return {
    positive: { assembly: cut.positive, position: cut.positiveCentroidOffset.applyQuaternion(rotation).add(region.position) },
    negative: { assembly: cut.negative, position: cut.negativeCentroidOffset.applyQuaternion(rotation).add(region.position) },
  };
}

function extent(region: Region, rotation: THREE.Quaternion, axis: THREE.Vector3): [number, number] {
  const direction = axis.clone().applyQuaternion(rotation.clone().invert());
  const origin = axis.dot(region.position);
  let min = Infinity;
  let max = -Infinity;
  for (const component of region.assembly.components) {
    for (let i = 0; i < component.positions.length; i += 3) {
      const p = component.positions;
      const distance = p[i] * direction.x + p[i + 1] * direction.y + p[i + 2] * direction.z;
      min = Math.min(min, distance);
      max = Math.max(max, distance);
    }
  }
  return [origin + min, origin + max];
}

function midpoint(region: Region, rotation: THREE.Quaternion): THREE.Vector3 {
  return region.assembly.min.clone().lerp(region.assembly.max, 0.5).applyQuaternion(rotation).add(region.position);
}

function subdivide(region: Region, options: FractureRequest, across: THREE.Vector3, height: THREE.Vector3): Region[] {
  const { rotation, direction, center } = options;
  const firstNormal = across.clone().addScaledVector(height, 0.47).addScaledVector(direction, 0.34).normalize();
  const first = split(region, rotation, firstNormal, firstNormal.dot(midpoint(region, rotation).lerp(center, 0.16)));
  if (!first) {
    const alternate = split(region, rotation, height, height.dot(midpoint(region, rotation)));
    return alternate ? [alternate.positive, alternate.negative] : [region];
  }

  const [larger, smaller] = first.positive.assembly.volume > first.negative.assembly.volume
    ? [first.positive, first.negative] : [first.negative, first.positive];
  const secondNormal = height.clone().addScaledVector(across, -0.35).addScaledVector(direction, -0.23).normalize();
  const second = split(larger, rotation, secondNormal, secondNormal.dot(midpoint(larger, rotation)));
  return second ? [smaller, second.positive, second.negative] : [larger, smaller];
}

function severedSupport(original: FractureRequest, rim: Region[]): boolean {
  const size = original.assembly.max.clone().sub(original.assembly.min);
  const horizontal = Math.max(size.x, size.z);
  const localAxis = size.y >= horizontal * 0.34 ? up
    : size.x > size.z ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1);
  const axis = localAxis.clone().applyQuaternion(original.rotation);
  const [low, high] = extent(original, original.rotation, axis);
  const endMargin = Math.max(0.045, (high - low) * 0.12);
  let spanningVolume = 0;
  for (const region of rim) {
    const [start, end] = extent(region, original.rotation, axis);
    if (start <= low + endMargin && end >= high - endMargin) spanningVolume += region.assembly.volume;
  }
  return spanningVolume < original.assembly.volume * 0.18;
}

export function buildSpatialCarve(options: FractureRequest, start: THREE.Vector3, end: THREE.Vector3,
  radius: number, mode: 'carve' | 'erase' | 'fragment'):
  { plan: ImpactFracture; removedVolume: number } | 'miss' | 'unsupported' {
  const { direction, rotation } = options;
  const across = new THREE.Vector3().crossVectors(Math.abs(direction.y) < 0.9 ? up : new THREE.Vector3(1, 0, 0), direction).normalize();
  const acrossUp = new THREE.Vector3().crossVectors(direction, across).normalize();
  const planes: [THREE.Vector3, number][] = [
    [direction, direction.dot(end) + radius],
    [direction.clone().negate(), -direction.dot(start) + radius],
  ];
  for (let i = 0; i < 8; i++) {
    const angle = i * Math.PI / 4;
    const normal = across.clone().multiplyScalar(Math.cos(angle)).addScaledVector(acrossUp, Math.sin(angle));
    planes.push([normal, normal.dot(start) + radius]);
  }

  let core: Region = options;
  const rim: Region[] = [];
  for (const [normal, offset] of planes) {
    const [min, max] = extent(core, rotation, normal);
    if (min >= offset - 0.002) return 'miss';
    if (max <= offset + 0.002) continue;
    // Skins below the slicer's thickness limit cannot become colliders.
    if (max - offset <= CONFIG.slicer.minThickness * 1.05) continue;
    const cut = split(core, rotation, normal, offset);
    if (!cut) return 'unsupported';
    rim.push(cut.positive);
    core = cut.negative;
  }

  const severed = options.fixed && severedSupport(options, rim);
  const base = options.fixed ? extent(options, rotation, up)[0] : 0;
  const pieces: FracturePiece[] = rim.map((piece) => ({
    ...piece,
    fixed: options.fixed && (!severed || extent(piece, rotation, up)[0] <= base + 0.12),
  }));
  if (mode === 'fragment') {
    pieces.push(...subdivide(core, options, across, acrossUp).map((piece) => ({ ...piece, fixed: false, ejected: true })));
  } else if (mode === 'carve' && core.assembly.volume >= 0.35 && rim.length > 0) {
    // Keep a chipped edge of substantial intersections as ejectable debris.
    const normal = across.clone().addScaledVector(acrossUp, 0.4).normalize();
    const [min, max] = extent(core, rotation, normal);
    const chip = split(core, rotation, normal, THREE.MathUtils.lerp(min, max, 0.82));
    if (chip) pieces.push({ ...chip.positive, fixed: false, ejected: true });
  }
  return { plan: { pieces, through: true, severed, leavesMissingMatter: mode !== 'fragment' }, removedVolume: core.assembly.volume };
}

export function buildImpactFracture(options: FractureRequest): ImpactFracture | null {
  const { rotation, direction, center, width, height, depth } = options;
  const across = new THREE.Vector3().crossVectors(up, direction);
  if (across.lengthSq() < 0.015) across.crossVectors(new THREE.Vector3(0, 0, 1), direction);
  across.normalize();
  const acrossUp = new THREE.Vector3().crossVectors(direction, across).normalize();

  if (!options.fixed) {
    const pieces = subdivide(options, options, across, acrossUp);
    return pieces.length > 1
      ? { pieces: pieces.map((piece) => ({ ...piece, fixed: false })), through: true, severed: false }
      : null;
  }

  if (options.trunkHit && depth === undefined) {
    const trunkNormal = up.clone().addScaledVector(direction, -0.22).addScaledVector(across, 0.13).normalize();
    const [low, high] = extent(options, rotation, trunkNormal);
    const offset = THREE.MathUtils.clamp(trunkNormal.dot(center), low + 0.27, high - 0.32);
    const cut = split(options, rotation, trunkNormal, offset);
    if (cut) {
      return {
        through: true,
        severed: true,
        pieces: [{ ...cut.negative, fixed: true }, { ...cut.positive, fixed: false }],
      };
    }
  }

  // Clip a beveled, slightly flared core along the actual flight path. Keeping each cut-off
  // side as its own hull leaves a true opening instead of filling it with a hull of the whole wall.
  const walls: [THREE.Vector3, number][] = [
    [across.clone().addScaledVector(acrossUp, 0.13).addScaledVector(direction, -0.075), width * 1.03],
    [across.clone().negate().addScaledVector(acrossUp, -0.10).addScaledVector(direction, 0.095), width],
    [acrossUp.clone().addScaledVector(across, -0.08).addScaledVector(direction, -0.105), height * 1.04],
    [acrossUp.clone().negate().addScaledVector(across, 0.10).addScaledVector(direction, 0.065), height],
    [across.clone().multiplyScalar(0.71).addScaledVector(acrossUp, 0.70).addScaledVector(direction, 0.035),
      width * 0.71 + height * 0.70 - Math.min(width, height) * 0.21],
  ];
  if (depth !== undefined) walls.push([direction.clone(), depth]);

  const rim: Region[] = [];
  let core: Region = options;
  for (const [plane, size] of walls) {
    const normal = plane.normalize();
    const offset = normal.dot(center) + size;
    const [min, max] = extent(core, rotation, normal);
    if (max <= offset + sliver) continue;
    if (min >= offset - sliver) return null;
    const next = split(core, rotation, normal, offset);
    if (!next) return null;
    rim.push(next.positive);
    core = next.negative;
  }

  const severed = depth === undefined && severedSupport(options, rim);
  const originalBase = severed ? extent(options, rotation, up)[0] : 0;
  return {
    pieces: [
      ...rim.map((piece) => ({
        ...piece,
        fixed: !severed || (options.anchored && extent(piece, rotation, up)[0] <= originalBase + 0.12),
      })),
      ...subdivide(core, options, across, acrossUp).map((piece) => ({ ...piece, fixed: false })),
    ],
    through: depth === undefined,
    severed,
  };
}
