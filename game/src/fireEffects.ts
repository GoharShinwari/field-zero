import * as THREE from 'three';
import { FlowTube } from './flowTube';

interface ParticleSlot {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  maxAge: number;
  kind: 'flame' | 'smoke' | 'ember' | 'steam';
}

const FLAME_POOL = 260;
const SMOKE_POOL = 180;

export class FireEffects {
  private scene: THREE.Scene;
  private group = new THREE.Group();

  private flameGeom: THREE.BufferGeometry;
  private flameMat: THREE.PointsMaterial;
  private flamePos = new Float32Array(FLAME_POOL * 3);
  private flameCol = new Float32Array(FLAME_POOL * 3);
  private flameSlots: ParticleSlot[] = [];

  private smokeGeom: THREE.BufferGeometry;
  private smokeMat: THREE.PointsMaterial;
  private smokePos = new Float32Array(SMOKE_POOL * 3);
  private smokeSlots: ParticleSlot[] = [];

  private wavePreviewLine: THREE.Line;
  private wavePreviewMat: THREE.LineBasicMaterial;
  private lights: THREE.PointLight[] = [];
  private lightClock = 0;
  private readonly ribbon = new FlowTube('fire');

  constructor(scene: THREE.Scene, smokeTex: THREE.Texture) {
    this.scene = scene;
    this.scene.add(this.group);
    this.group.add(this.ribbon.mesh);

    for (let i = 0; i < FLAME_POOL; i++) {
      this.flamePos[i * 3 + 1] = -999;
      this.flameSlots.push({
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        age: 0,
        maxAge: 0.4,
        kind: 'flame',
      });
    }
    this.flameGeom = new THREE.BufferGeometry();
    this.flameGeom.setAttribute('position', new THREE.BufferAttribute(this.flamePos, 3));
    this.flameGeom.setAttribute('color', new THREE.BufferAttribute(this.flameCol, 3));
    this.flameMat = new THREE.PointsMaterial({
      size: 0.72,
      map: smokeTex,
      vertexColors: true,
      transparent: true,
      opacity: 0.94,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const flamePoints = new THREE.Points(this.flameGeom, this.flameMat);
    flamePoints.frustumCulled = false;
    flamePoints.renderOrder = 5;
    this.group.add(flamePoints);

    for (let i = 0; i < SMOKE_POOL; i++) {
      this.smokePos[i * 3 + 1] = -999;
      this.smokeSlots.push({
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        age: 0,
        maxAge: 1.0,
        kind: 'smoke',
      });
    }
    this.smokeGeom = new THREE.BufferGeometry();
    this.smokeGeom.setAttribute('position', new THREE.BufferAttribute(this.smokePos, 3));
    this.smokeMat = new THREE.PointsMaterial({
      size: 0.92,
      map: smokeTex,
      color: 0x3b3532,
      transparent: true,
      opacity: 0.36,
      depthWrite: false,
    });
    const smokePoints = new THREE.Points(this.smokeGeom, this.smokeMat);
    smokePoints.frustumCulled = false;
    smokePoints.renderOrder = 4;
    this.group.add(smokePoints);

    const previewGeom = new THREE.BufferGeometry();
    previewGeom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(24 * 3), 3));
    this.wavePreviewMat = new THREE.LineBasicMaterial({
      color: 0xff8b3d,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    this.wavePreviewLine = new THREE.Line(previewGeom, this.wavePreviewMat);
    this.wavePreviewLine.visible = false;
    this.wavePreviewLine.frustumCulled = false;
    this.group.add(this.wavePreviewLine);

    for (let i = 0; i < 3; i++) {
      const l = new THREE.PointLight(0xff7722, 0, 12, 1.8);
      l.visible = false;
      this.group.add(l);
      this.lights.push(l);
    }
  }

  public spawnFlame(
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    blue: boolean,
    maxAge = 0.34,
    kind: 'flame' | 'ember' = 'flame',
    intensity = 1.0
  ): void {
    if (intensity <= 0.05) return;
    for (let i = 0; i < FLAME_POOL; i++) {
      const s = this.flameSlots[i];
      if (s.active) continue;
      s.active = true;
      s.pos.copy(pos);
      s.vel.copy(vel);
      s.age = 0;
      s.maxAge = maxAge;
      s.kind = kind;
      this.flamePos[i * 3] = pos.x;
      this.flamePos[i * 3 + 1] = pos.y;
      this.flamePos[i * 3 + 2] = pos.z;
      if (blue) {
        this.flameCol[i * 3] = kind === 'ember' ? 0.55 : 0.65;
        this.flameCol[i * 3 + 1] = kind === 'ember' ? 0.85 : 0.92;
        this.flameCol[i * 3 + 2] = 1.0;
      } else {
        this.flameCol[i * 3] = 1.0;
        this.flameCol[i * 3 + 1] = kind === 'ember' ? 0.42 : 0.72;
        this.flameCol[i * 3 + 2] = kind === 'ember' ? 0.12 : 0.25;
      }
      return;
    }
  }

  public spawnSmoke(
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    maxAge = 0.9,
    steam = false,
    intensity = 1.0
  ): void {
    if (intensity <= 0.05) return;
    for (let i = 0; i < SMOKE_POOL; i++) {
      const s = this.smokeSlots[i];
      if (s.active) continue;
      s.active = true;
      s.pos.copy(pos);
      s.vel.copy(vel);
      s.age = 0;
      s.maxAge = maxAge;
      s.kind = steam ? 'steam' : 'smoke';
      this.smokePos[i * 3] = pos.x;
      this.smokePos[i * 3 + 1] = pos.y;
      this.smokePos[i * 3 + 2] = pos.z;
      return;
    }
  }

  public setWavePreview(
    visible: boolean,
    points: THREE.Vector3[],
    blue: boolean
  ): void {
    if (!visible || points.length < 2) {
      this.wavePreviewLine.visible = false;
      return;
    }
    this.wavePreviewLine.visible = true;
    this.wavePreviewMat.color.setHex(blue ? 0x5cc4ff : 0xff8b3d);
    const attr = this.wavePreviewLine.geometry.getAttribute('position') as THREE.BufferAttribute;
    const count = Math.min(24, points.length);
    for (let i = 0; i < count; i++) {
      attr.setXYZ(i, points[i].x, points[i].y, points[i].z);
    }
    this.wavePreviewLine.geometry.setDrawRange(0, count);
    attr.needsUpdate = true;
  }

  public update(
    worldDt: number,
    realDt: number,
    lightSources: THREE.Vector3[],
    blue: boolean,
    intensity: number,
    reducedFlashes: boolean
  ): void {
    this.lightClock += realDt;
    const stepDt = Math.max(0.001, worldDt);

    for (let i = 0; i < FLAME_POOL; i++) {
      const s = this.flameSlots[i];
      if (!s.active) continue;
      s.age += stepDt;
      if (s.age >= s.maxAge) {
        s.active = false;
        this.flamePos[i * 3 + 1] = -999;
        continue;
      }
      const t = s.age / s.maxAge;
      s.vel.y += (s.kind === 'ember' ? 2.4 : 3.2) * stepDt;
      s.vel.multiplyScalar(Math.exp(-stepDt * 2.2));
      s.pos.addScaledVector(s.vel, stepDt);
      this.flamePos[i * 3] = s.pos.x;
      this.flamePos[i * 3 + 1] = s.pos.y;
      this.flamePos[i * 3 + 2] = s.pos.z;

      const fade = Math.max(0, 1 - t * t);
      const hotBoost = s.kind === 'ember' ? 1.32 : 1.0 + (1 - t) * 0.34;
      if (blue) {
        this.flameCol[i * 3] = (0.78 * (1 - t) + 0.16 * t) * fade * hotBoost;
        this.flameCol[i * 3 + 1] = (1.15 * (1 - t) + 0.56 * t) * fade * hotBoost;
        this.flameCol[i * 3 + 2] = 1.48 * fade * hotBoost;
      } else {
        this.flameCol[i * 3] = 1.42 * fade * hotBoost;
        this.flameCol[i * 3 + 1] = (1.02 * (1 - t) + 0.24 * t) * fade * hotBoost;
        this.flameCol[i * 3 + 2] = (0.48 * (1 - t) + 0.05 * t) * fade * hotBoost;
      }
    }
    this.flameGeom.attributes.position.needsUpdate = true;
    this.flameGeom.attributes.color.needsUpdate = true;
    this.flameMat.opacity = 0.88 * Math.max(0.25, intensity);

    for (let i = 0; i < SMOKE_POOL; i++) {
      const s = this.smokeSlots[i];
      if (!s.active) continue;
      s.age += stepDt;
      if (s.age >= s.maxAge) {
        s.active = false;
        this.smokePos[i * 3 + 1] = -999;
        continue;
      }
      s.vel.y += 1.6 * stepDt;
      s.vel.multiplyScalar(Math.exp(-stepDt * 1.4));
      s.pos.addScaledVector(s.vel, stepDt);
      this.smokePos[i * 3] = s.pos.x;
      this.smokePos[i * 3 + 1] = s.pos.y;
      this.smokePos[i * 3 + 2] = s.pos.z;
    }
    this.smokeGeom.attributes.position.needsUpdate = true;
    this.smokeMat.opacity = 0.34 * Math.max(0.25, intensity);

    const lightColor = blue ? 0x5cc4ff : 0xff7724;
    for (let i = 0; i < this.lights.length; i++) {
      const l = this.lights[i];
      const target = lightSources[i];
      if (!target || reducedFlashes || intensity < 0.1) {
        l.visible = false;
        l.intensity = 0;
        continue;
      }
      l.visible = true;
      l.position.copy(target);
      l.color.setHex(lightColor);
      const flicker = 0.82 + 0.25 * Math.sin(this.lightClock * 17 + i * 2.1);
      l.intensity = 6.5 * flicker * intensity;
    }
  }

  public setFlameRibbon(points: readonly THREE.Vector3[], width: number, intensity: number, blue: boolean,
    quiet: boolean, loop = false): void {
    this.ribbon.update(points, width, this.lightClock * (quiet ? .38 : 1), intensity * (quiet ? .7 : 1),
      blue ? 0x2e7dff : 0xff7620, loop);
  }

  public clear(): void {
    this.ribbon.hide();
    this.wavePreviewLine.visible = false;
    for (let i = 0; i < FLAME_POOL; i++) {
      this.flameSlots[i].active = false;
      this.flamePos[i * 3 + 1] = -999;
    }
    for (let i = 0; i < SMOKE_POOL; i++) {
      this.smokeSlots[i].active = false;
      this.smokePos[i * 3 + 1] = -999;
    }
    this.flameGeom.attributes.position.needsUpdate = true;
    this.smokeGeom.attributes.position.needsUpdate = true;
    for (const l of this.lights) {
      l.visible = false;
      l.intensity = 0;
    }
  }

  public dispose(): void {
    this.clear();
    this.ribbon.dispose();
    this.flameGeom.dispose();
    this.flameMat.dispose();
    this.smokeGeom.dispose();
    this.smokeMat.dispose();
    this.wavePreviewLine.geometry.dispose();
    this.wavePreviewMat.dispose();
    this.group.removeFromParent();
  }
}
