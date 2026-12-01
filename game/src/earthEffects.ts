import * as THREE from 'three';

interface GritParticle {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  maxAge: number;
}

const GRIT_POOL = 200;

export class EarthEffects {
  private scene: THREE.Scene;
  private group = new THREE.Group();

  private gritGeom: THREE.BufferGeometry;
  private gritMat: THREE.PointsMaterial;
  private gritPos = new Float32Array(GRIT_POOL * 3);
  private grits: GritParticle[] = [];

  private terrainRing: THREE.Mesh;
  private terrainRingMat: THREE.MeshBasicMaterial;
  private terrainColMesh: THREE.Mesh;
  private terrainColMat: THREE.MeshBasicMaterial;

  private wallPreviewGroup = new THREE.Group();
  private wallSlabs: THREE.Mesh[] = [];
  private wallPreviewMat: THREE.MeshBasicMaterial;
  private readonly constructionVertices = new Float32Array(108);
  private readonly constructionGhost = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({
    color: 0xd6b072, transparent: true, opacity: .4, depthWrite: false, wireframe: true,
  }));

  private crackRings: { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; age: number; dur: number }[] = [];
  private crackGeom: THREE.RingGeometry;

  constructor(scene: THREE.Scene, smokeTex: THREE.Texture) {
    this.scene = scene;
    this.scene.add(this.group);

    for (let i = 0; i < GRIT_POOL; i++) {
      this.gritPos[i * 3 + 1] = -999;
      this.grits.push({
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        age: 0,
        maxAge: 0.65,
      });
    }
    this.gritGeom = new THREE.BufferGeometry();
    this.gritGeom.setAttribute('position', new THREE.BufferAttribute(this.gritPos, 3));
    this.gritMat = new THREE.PointsMaterial({
      size: 0.48,
      map: smokeTex,
      color: 0xb59a74,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
    });
    const points = new THREE.Points(this.gritGeom, this.gritMat);
    points.frustumCulled = false;
    points.renderOrder = 4;
    this.group.add(points);

    const ringGeom = new THREE.RingGeometry(0.9, 1.0, 44);
    ringGeom.rotateX(-Math.PI / 2);
    this.terrainRingMat = new THREE.MeshBasicMaterial({
      color: 0xd6b072,
      transparent: true,
      opacity: 0.65,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.terrainRing = new THREE.Mesh(ringGeom, this.terrainRingMat);
    this.terrainRing.visible = false;
    this.group.add(this.terrainRing);

    const colGeom = new THREE.CylinderGeometry(1, 1, 1, 24, 1, true);
    this.terrainColMat = new THREE.MeshBasicMaterial({
      color: 0xc8a468,
      transparent: true,
      opacity: 0.22,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.terrainColMesh = new THREE.Mesh(colGeom, this.terrainColMat);
    this.terrainColMesh.visible = false;
    this.group.add(this.terrainColMesh);
    this.constructionGhost.geometry.setAttribute('position',
      new THREE.BufferAttribute(this.constructionVertices, 3).setUsage(THREE.DynamicDrawUsage));
    this.constructionGhost.frustumCulled = this.constructionGhost.visible = false;
    this.group.add(this.constructionGhost);

    this.wallPreviewMat = new THREE.MeshBasicMaterial({
      color: 0xd6b072,
      transparent: true,
      opacity: 0.36,
      depthWrite: false,
    });
    const slabGeom = new THREE.BoxGeometry(1.18, 1.0, 0.58);
    for (let i = 0; i < 4; i++) {
      const m = new THREE.Mesh(slabGeom, this.wallPreviewMat);
      this.wallPreviewGroup.add(m);
      this.wallSlabs.push(m);
    }
    this.wallPreviewGroup.visible = false;
    this.group.add(this.wallPreviewGroup);

    this.crackGeom = new THREE.RingGeometry(0.65, 1.0, 14);
    this.crackGeom.rotateX(-Math.PI / 2);
  }

  public spawnGritBurst(center: THREE.Vector3, radius: number, count = 18, intensity = 1.0): void {
    if (intensity <= 0.05) return;
    let spawned = 0;
    for (let i = 0; i < GRIT_POOL && spawned < count; i++) {
      const g = this.grits[i];
      if (g.active) continue;
      g.active = true;
      const a = Math.random() * Math.PI * 2;
      const r = Math.random() * radius * 0.8;
      g.pos.set(center.x + Math.cos(a) * r, center.y + 0.15, center.z + Math.sin(a) * r);
      g.vel.set(Math.cos(a) * (1.2 + Math.random() * 2.5), 2.5 + Math.random() * 4.5, Math.sin(a) * (1.2 + Math.random() * 2.5));
      g.age = 0;
      g.maxAge = 0.45 + Math.random() * 0.35;
      this.gritPos[i * 3] = g.pos.x;
      this.gritPos[i * 3 + 1] = g.pos.y;
      this.gritPos[i * 3 + 2] = g.pos.z;
      spawned++;
    }
  }

  public spawnCrackRing(center: THREE.Vector3, radius: number, intensity = 1.0): void {
    if (!intensity || intensity <= 0.05 || this.crackRings.length >= 10) return;
    const mat = new THREE.MeshBasicMaterial({
      color: 0xd8a85e,
      transparent: true,
      opacity: 0.72 * intensity,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.crackGeom, mat);
    mesh.position.set(center.x, center.y + 0.06, center.z);
    mesh.scale.setScalar(Math.max(0.5, radius * 0.85));
    this.group.add(mesh);
    this.crackRings.push({ mesh, mat, age: 0, dur: 1.6 });
  }

  public update(
    worldDt: number,
    params: {
      terrainPreview?: {
        pos: THREE.Vector3;
        radius: number;
        deltaY: number;
        valid: boolean;
      };
      wallPreview?: {
        slabs: { pos: THREE.Vector3; quat: THREE.Quaternion; height: number }[];
        valid: boolean;
      };
      constructionPreview?: {
        pos: THREE.Vector3;
        quat: THREE.Quaternion;
        size: THREE.Vector3;
        rise: number;
        valid: boolean;
      };
      intensity: number;
    }
  ): void {
    const fx = params.intensity;

    if (params.terrainPreview) {
      const tp = params.terrainPreview;
      this.terrainRing.visible = true;
      this.terrainRing.position.set(tp.pos.x, tp.pos.y + 0.08, tp.pos.z);
      this.terrainRing.scale.setScalar(tp.radius);
      const col = tp.valid ? (tp.deltaY < 0 ? 0xe09f5c : 0xd6b072) : 0xe87a66;
      this.terrainRingMat.color.setHex(col);
      this.terrainRingMat.opacity = 0.65 * Math.max(0.35, fx);

      this.terrainColMesh.visible = true;
      this.terrainColMesh.position.set(tp.pos.x, tp.pos.y + tp.deltaY * 0.5, tp.pos.z);
      this.terrainColMesh.scale.set(tp.radius * 0.82, Math.max(0.25, Math.abs(tp.deltaY)), tp.radius * 0.82);
      this.terrainColMat.color.setHex(col);
      this.terrainColMat.opacity = 0.20 * Math.max(0.35, fx);
    } else {
      this.terrainRing.visible = false;
      this.terrainColMesh.visible = false;
    }

    if (params.wallPreview && params.wallPreview.slabs.length > 0) {
      this.wallPreviewGroup.visible = true;
      this.wallPreviewMat.color.setHex(params.wallPreview.valid ? 0xd6b072 : 0xe87a66);
      this.wallPreviewMat.opacity = (params.wallPreview.valid ? 0.38 : 0.34) * Math.max(0.35, fx);
      for (let i = 0; i < this.wallSlabs.length; i++) {
        const m = this.wallSlabs[i];
        const s = params.wallPreview.slabs[i];
        if (!s) {
          m.visible = false;
          continue;
        }
        m.visible = true;
        m.position.copy(s.pos);
        m.quaternion.copy(s.quat);
        m.scale.set(1, s.height, 1);
      }
    } else {
      this.wallPreviewGroup.visible = false;
    }
    const preview = params.constructionPreview;
    this.constructionGhost.visible = !!preview;
    if (preview) {
      const triangles = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4,
        3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5];
      const { x, y, z } = preview.size;
      for (const [i, index] of triangles.entries()) {
        const front = index < 4 ? 1 : -1;
        this.constructionVertices[i * 3] = (index % 4 === 0 || index % 4 === 3 ? -1 : 1) * x * .5;
        this.constructionVertices[i * 3 + 1] = (index % 4 < 2 ? -y : y) * .5 - front * preview.rise * .5;
        this.constructionVertices[i * 3 + 2] = front * z * .5;
      }
      this.constructionGhost.geometry.attributes.position.needsUpdate = true;
      this.constructionGhost.position.copy(preview.pos);
      this.constructionGhost.quaternion.copy(preview.quat);
      this.constructionGhost.material.color.setHex(preview.valid ? 0xffd08a : 0xea7461);
      this.constructionGhost.material.opacity = Math.max(.25, .6 * fx);
    }

    const stepDt = Math.max(0.001, worldDt);
    for (let i = 0; i < GRIT_POOL; i++) {
      const g = this.grits[i];
      if (!g.active) continue;
      g.age += stepDt;
      if (g.age >= g.maxAge) {
        g.active = false;
        this.gritPos[i * 3 + 1] = -999;
        continue;
      }
      g.vel.y -= 9.5 * stepDt;
      g.pos.addScaledVector(g.vel, stepDt);
      this.gritPos[i * 3] = g.pos.x;
      this.gritPos[i * 3 + 1] = g.pos.y;
      this.gritPos[i * 3 + 2] = g.pos.z;
    }
    this.gritGeom.attributes.position.needsUpdate = true;
    this.gritMat.opacity = 0.62 * Math.max(0.25, fx);

    for (let i = this.crackRings.length - 1; i >= 0; i--) {
      const c = this.crackRings[i];
      c.age += stepDt;
      if (c.age >= c.dur) {
        this.group.remove(c.mesh);
        c.mat.dispose();
        this.crackRings.splice(i, 1);
        continue;
      }
      c.mat.opacity = 0.55 * (1 - c.age / c.dur) * Math.max(0.25, fx);
    }
  }

  public clear(): void {
    this.terrainRing.visible = false;
    this.terrainColMesh.visible = false;
    this.wallPreviewGroup.visible = false;
    this.constructionGhost.visible = false;
    for (let i = 0; i < GRIT_POOL; i++) {
      this.grits[i].active = false;
      this.gritPos[i * 3 + 1] = -999;
    }
    this.gritGeom.attributes.position.needsUpdate = true;
    for (const c of this.crackRings) {
      this.group.remove(c.mesh);
      c.mat.dispose();
    }
    this.crackRings = [];
  }

  public dispose(): void {
    this.clear();
    this.constructionGhost.geometry.dispose();
    this.constructionGhost.material.dispose();
    this.gritGeom.dispose();
    this.gritMat.dispose();
    this.terrainRing.geometry.dispose();
    this.terrainRingMat.dispose();
    this.terrainColMesh.geometry.dispose();
    this.terrainColMat.dispose();
    this.wallSlabs[0]?.geometry.dispose();
    this.wallPreviewMat.dispose();
    this.crackGeom.dispose();
    this.group.removeFromParent();
  }
}
