import * as THREE from 'three';
import type { Dimensions } from './districtProps';
import type { SliceableEntity } from './physics';

interface BlockBatch {
  mesh: THREE.InstancedMesh;
  entries: BlockEntry[];
}

interface BlockEntry {
  index: number;
  matrix: THREE.Matrix4;
  radius: number;
  color?: THREE.Color;
}

const CELL_SIZE = 32;
const CELL_CAPACITY = 128;

export class DistrictBlockRendering {
  private readonly geometry = new THREE.BoxGeometry(1, 1, 1);
  private readonly material = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: .91 });
  private readonly cells = new Map<string, BlockBatch[]>();
  private readonly dirtyBounds = new Set<BlockBatch>();
  private readonly instanceBounds = new THREE.Sphere();

  constructor(private readonly parent: THREE.Group) {}

  public add(entity: SliceableEntity, size: Dimensions, color: number): void {
    const matrix = new THREE.Matrix4().compose(entity.currPos, entity.currQuat, new THREE.Vector3(...size));
    const release = this.addInstance(entity, this.geometry, this.material, matrix, Math.hypot(...size) / 2, new THREE.Color(color));
    this.hideIntact(entity, [release]);
  }

  public addOpaqueAssembly(entity: SliceableEntity): void {
    const meshes: THREE.Mesh<THREE.BufferGeometry, THREE.Material>[] = [];
    for (const child of entity.mesh.children) {
      if (!(child instanceof THREE.Mesh) || Array.isArray(child.material) || child.material.transparent) return;
      meshes.push(child);
    }
    if (!meshes.length) return;
    const transform = new THREE.Matrix4().compose(entity.currPos, entity.currQuat, new THREE.Vector3(1, 1, 1));
    this.hideIntact(entity, meshes.map(({ geometry, material }) =>
      this.addInstance(entity, geometry, material, transform, entity.assembly.boundingRadius)));
  }

  private addInstance(entity: SliceableEntity, geometry: THREE.BufferGeometry, material: THREE.Material,
    matrix: THREE.Matrix4, radius: number, color?: THREE.Color): () => void {
    const pos = entity.currPos;
    const x = Math.floor(pos.x / CELL_SIZE);
    const y = Math.floor(pos.y / CELL_SIZE);
    const z = Math.floor(pos.z / CELL_SIZE);
    const key = `${x}/${y}/${z}/${geometry.id}/${material.id}`;
    let batches = this.cells.get(key);
    if (!batches) {
      batches = [];
      this.cells.set(key, batches);
    }
    let batch = batches.find((entry) => entry.entries.length < CELL_CAPACITY);
    if (!batch) {
      const mesh = new THREE.InstancedMesh(geometry, material, CELL_CAPACITY);
      mesh.count = 0;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.boundingSphere = new THREE.Sphere();
      batch = { mesh, entries: [] };
      batches.push(batch);
      this.parent.add(mesh);
    }
    const entry = { index: batch.entries.length, matrix, radius, color };
    batch.entries.push(entry);
    batch.mesh.count = batch.entries.length;
    batch.mesh.visible = true;
    this.expandBounds(batch, entry);
    this.write(batch, entry);
    const owner = batch;
    return () => {
      const last = owner.entries.pop();
      if (last && last !== entry) {
        last.index = entry.index;
        owner.entries[last.index] = last;
        this.write(owner, last);
      }
      owner.mesh.count = owner.entries.length;
      if (owner.entries.length) this.dirtyBounds.add(owner);
      else {
        owner.mesh.visible = false;
        owner.mesh.boundingSphere!.makeEmpty();
        this.dirtyBounds.delete(owner);
      }
    };
  }

  // Bounds are tightened only after the batch loses instances, before its next render.
  public prepareView(): void {
    for (const batch of this.dirtyBounds) {
      batch.mesh.boundingSphere!.makeEmpty();
      for (const entry of batch.entries) this.expandBounds(batch, entry);
    }
    this.dirtyBounds.clear();
  }

  private expandBounds(batch: BlockBatch, entry: BlockEntry): void {
    this.instanceBounds.center.setFromMatrixPosition(entry.matrix);
    this.instanceBounds.radius = entry.radius;
    batch.mesh.boundingSphere!.union(this.instanceBounds);
  }

  private hideIntact(entity: SliceableEntity, release: (() => void)[]): void {
    entity.mesh.visible = false;
    entity.releaseRenderInstance = () => {
      entity.releaseRenderInstance = undefined;
      entity.mesh.visible = true;
      for (const remove of release) remove();
    };
  }

  private write(batch: BlockBatch, entry: BlockEntry): void {
    batch.mesh.setMatrixAt(entry.index, entry.matrix);
    if (entry.color) {
      batch.mesh.setColorAt(entry.index, entry.color);
      batch.mesh.instanceColor!.needsUpdate = true;
    }
    batch.mesh.instanceMatrix.needsUpdate = true;
  }
}
