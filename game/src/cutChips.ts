import * as THREE from 'three';
import { PropMaterialKind } from './config';

const up = new THREE.Vector3(0, 1, 0);
const materialKinds = ['wood', 'concrete', 'metal'] as const;
const capacity = 40;

interface Chip {
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  life: number;
  duration: number;
  size: number;
  roll: number;
}

export class CutChips {
  private readonly mesh: Record<PropMaterialKind, THREE.InstancedMesh>;
  private readonly pool: Record<PropMaterialKind, Chip[]>;
  private readonly instance = new THREE.Object3D();
  private readonly direction = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    const makeMesh = (geometry: THREE.BufferGeometry, color: number) => {
      const mesh = new THREE.InstancedMesh(geometry, new THREE.MeshBasicMaterial({ color }), capacity);
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      scene.add(mesh);
      return mesh;
    };
    const pool = () => Array.from({ length: capacity }, () => ({
      position: new THREE.Vector3(), velocity: new THREE.Vector3(), life: 0, duration: 1, size: 1, roll: 0,
    }));
    this.mesh = {
      wood: makeMesh(new THREE.CylinderGeometry(0.003, 0.014, 0.18, 3), 0xf1c68e),
      concrete: makeMesh(new THREE.DodecahedronGeometry(0.043, 0), 0xd9cbb3),
      metal: makeMesh(new THREE.CylinderGeometry(0.002, 0.005, 0.16, 3), 0xffe6a3),
    };
    this.pool = { wood: pool(), concrete: pool(), metal: pool() };
  }

  public emit(segments: THREE.Vector3[], normal: THREE.Vector3, slash: THREE.Vector3, kind: PropMaterialKind, density: number): void {
    let remaining = Math.ceil((kind === 'metal' ? 5 : 9) * density);
    for (const chip of this.pool[kind]) {
      if (remaining === 0) break;
      if (chip.life > 0) continue;
      const sample = Math.floor(Math.random() * (segments.length / 2)) * 2;
      chip.position.lerpVectors(segments[sample], segments[sample + 1], Math.random());
      chip.velocity.copy(slash).multiplyScalar((kind === 'metal' ? 6 : 2.3) * (0.45 + Math.random()));
      chip.velocity.addScaledVector(normal, (Math.random() - 0.5) * 3.2);
      chip.velocity.y += 0.38 + Math.random() * 1.4;
      chip.life = (kind === 'metal' ? 0.17 : 0.39) + Math.random() * 0.17;
      chip.duration = chip.life;
      chip.size = 0.45 + Math.random() * 0.7;
      chip.roll = Math.random() * Math.PI * 2;
      remaining--;
    }
  }

  public update(dt: number): void {
    for (const kind of materialKinds) {
      const mesh = this.mesh[kind];
      let count = 0;
      for (const chip of this.pool[kind]) {
        if (chip.life <= 0) continue;
        chip.life -= dt;
        if (chip.life <= 0) continue;
        chip.velocity.y -= dt * (kind === 'metal' ? 13 : 10);
        chip.position.addScaledVector(chip.velocity, dt);
        this.direction.copy(chip.velocity).normalize();
        this.instance.quaternion.setFromUnitVectors(up, this.direction);
        if (kind !== 'metal') this.instance.rotateX(chip.roll + chip.life * 14);
        this.instance.position.copy(chip.position);
        this.instance.scale.setScalar(chip.size * Math.min(1, chip.life / chip.duration * 2.5));
        this.instance.updateMatrix();
        mesh.setMatrixAt(count++, this.instance.matrix);
      }
      if (mesh.count || count) mesh.instanceMatrix.needsUpdate = true;
      mesh.count = count;
    }
  }

  public clear(): void {
    for (const kind of materialKinds) {
      for (const chip of this.pool[kind]) chip.life = 0;
      this.mesh[kind].count = 0;
    }
  }
}
