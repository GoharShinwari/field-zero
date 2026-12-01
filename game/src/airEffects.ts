import * as THREE from 'three';
import { FlowTube } from './flowTube';

interface WindWisp {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  maxAge: number;
  vortexCenter?: THREE.Vector3;
  vortexRadius?: number;
}

const WISP_POOL = 220;

export class AirEffects {
  private scene: THREE.Scene;
  private group = new THREE.Group();

  private wispGeom: THREE.BufferGeometry;
  private wispMat: THREE.PointsMaterial;
  private wispPos = new Float32Array(WISP_POOL * 3);
  private wisps: WindWisp[] = [];

  private previewRing: THREE.Mesh;
  private previewMat: THREE.MeshBasicMaterial;

  private shieldArc: THREE.Mesh;
  private shieldMat: THREE.MeshBasicMaterial;

  private readonly vortexStrands = [new FlowTube('air'), new FlowTube('air')];
  private readonly shieldFlow = new FlowTube('air');
  private readonly streamFlow = new FlowTube('air');
  private readonly flowPoints = Array.from({ length: 27 }, () => new THREE.Vector3());
  private readonly shieldPoints = Array.from({ length: 15 }, () => new THREE.Vector3());
  private readonly shieldSide = new THREE.Vector3();

  private gustBursts: { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; age: number; dur: number; vel: THREE.Vector3 }[] = [];
  private burstRingGeom: THREE.RingGeometry;
  private clock = 0;

  constructor(scene: THREE.Scene, smokeTex: THREE.Texture) {
    this.scene = scene;
    this.scene.add(this.group);

    for (let i = 0; i < WISP_POOL; i++) {
      this.wispPos[i * 3 + 1] = -999;
      this.wisps.push({
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        age: 0,
        maxAge: 0.55,
      });
    }
    this.wispGeom = new THREE.BufferGeometry();
    this.wispGeom.setAttribute('position', new THREE.BufferAttribute(this.wispPos, 3));
    this.wispMat = new THREE.PointsMaterial({
      size: 0.56,
      map: smokeTex,
      color: 0xe6fff8,
      transparent: true,
      opacity: 0.52,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const points = new THREE.Points(this.wispGeom, this.wispMat);
    points.frustumCulled = false;
    points.renderOrder = 4;
    this.group.add(points);

    const prevGeom = new THREE.RingGeometry(0.92, 1.0, 48);
    prevGeom.rotateX(-Math.PI / 2);
    this.previewMat = new THREE.MeshBasicMaterial({
      color: 0xc2ebe2,
      transparent: true,
      opacity: 0.45,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.previewRing = new THREE.Mesh(prevGeom, this.previewMat);
    this.previewRing.visible = false;
    this.group.add(this.previewRing);

    const shieldGeom = new THREE.SphereGeometry(1.65, 20, 14, 0, Math.PI * 0.72, Math.PI * 0.25, Math.PI * 0.5);
    this.shieldMat = new THREE.MeshBasicMaterial({
      color: 0xd6f3ed,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.shieldArc = new THREE.Mesh(shieldGeom, this.shieldMat);
    this.shieldArc.visible = false;
    this.group.add(this.shieldArc);

    this.group.add(this.shieldFlow.mesh, this.streamFlow.mesh, ...this.vortexStrands.map((strand) => strand.mesh));

    this.burstRingGeom = new THREE.RingGeometry(0.55, 0.78, 24);
  }

  public spawnWisp(
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    maxAge = 0.48,
    intensity = 1.0,
    vortex?: { center: THREE.Vector3; radius: number }
  ): void {
    if (intensity <= 0.05) return;
    for (let i = 0; i < WISP_POOL; i++) {
      const w = this.wisps[i];
      if (w.active) continue;
      w.active = true;
      w.pos.copy(pos);
      w.vel.copy(vel);
      w.age = 0;
      w.maxAge = maxAge;
      w.vortexCenter = vortex?.center.clone();
      w.vortexRadius = vortex?.radius;
      this.wispPos[i * 3] = pos.x;
      this.wispPos[i * 3 + 1] = pos.y;
      this.wispPos[i * 3 + 2] = pos.z;
      return;
    }
  }

  public spawnGustArc(pos: THREE.Vector3, dir: THREE.Vector3, scale = 1.0, intensity = 1.0): void {
    if (intensity <= 0.05 || this.gustBursts.length >= 12) return;
    const mat = new THREE.MeshBasicMaterial({
      color: 0xe6f7f3,
      transparent: true,
      opacity: 0.38 * intensity,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.burstRingGeom, mat);
    mesh.position.copy(pos);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir.clone().normalize());
    mesh.scale.setScalar(scale);
    this.group.add(mesh);
    this.gustBursts.push({
      mesh,
      mat,
      age: 0,
      dur: 0.24,
      vel: dir.clone().normalize().multiplyScalar(18),
    });
  }

  public update(
    worldDt: number,
    realDt: number,
    params: {
      preview?: { pos: THREE.Vector3; radius: number };
      vortex?: { center: THREE.Vector3; radius: number; height: number; strength: number };
      shield?: { pos: THREE.Vector3; dir: THREE.Vector3; pulse: number };
      stream?: { from: THREE.Vector3; direction: THREE.Vector3; reach: number };
      intensity: number;
      reducedEffects: boolean;
    }
  ): void {
    this.clock += realDt;
    const fx = params.reducedEffects ? params.intensity * 0.4 : params.intensity;
    if (params.stream && params.stream.reach > .35) {
      const { from, direction, reach } = params.stream;
      this.shieldSide.set(direction.z, 0, -direction.x).normalize();
      for (const [index, point] of this.flowPoints.entries()) {
        const progress = index / (this.flowPoints.length - 1);
        const wave = progress * Math.PI * 3 - this.clock * 9;
        point.copy(from).addScaledVector(direction, progress * reach)
          .addScaledVector(this.shieldSide, Math.sin(wave) * progress * reach * .105);
        point.y += Math.cos(wave) * progress * reach * .045;
      }
      this.streamFlow.update(this.flowPoints, .075 + reach * .01, this.clock, fx, 0xc2e3ea);
    } else this.streamFlow.hide();

    if (params.preview) {
      this.previewRing.visible = true;
      this.previewRing.position.copy(params.preview.pos);
      this.previewRing.position.y += 0.08;
      this.previewRing.scale.setScalar(params.preview.radius);
      this.previewMat.opacity = 0.42 * Math.max(0.35, fx);
    } else {
      this.previewRing.visible = false;
    }

    if (params.shield) {
      this.shieldArc.visible = true;
      this.shieldArc.position.copy(params.shield.pos);
      this.shieldArc.lookAt(params.shield.pos.clone().add(params.shield.dir));
      this.shieldArc.rotateY(-Math.PI * 0.5);
      this.shieldMat.opacity = (.03 + params.shield.pulse * .18) * fx;
      const { pos, dir, pulse } = params.shield;
      this.shieldSide.set(dir.z, 0, -dir.x).normalize();
      for (const [i, point] of this.shieldPoints.entries()) {
        const u = i / (this.shieldPoints.length - 1);
        const curl = Math.sin(u * Math.PI);
        point.copy(pos).addScaledVector(this.shieldSide, (u - .5) * 3.25)
          .addScaledVector(dir, curl * 1.22);
        point.y += Math.sin(u * Math.PI * 2 - this.clock * 4) * .48;
      }
      this.shieldFlow.update(this.shieldPoints, .095 + pulse * .07, this.clock, fx * (.8 + pulse * .45), 0xb2e2df);
    } else {
      this.shieldArc.visible = false;
      this.shieldFlow.hide();
    }

    if (params.vortex && params.vortex.strength > 0.02) {
      const v = params.vortex;
      for (const [index, strand] of this.vortexStrands.entries()) {
        if (index && params.reducedEffects) { strand.hide(); continue; }
        for (const [i, point] of this.flowPoints.entries()) {
          const u = i / (this.flowPoints.length - 1);
          const angle = u * (index ? 13 : 18) + this.clock * 4.3 + Math.PI * index;
          const radius = v.radius * (.32 + .65 * u) * (.91 + .09 * Math.sin(angle * 2));
          point.set(v.center.x + Math.cos(angle) * radius, v.center.y + .2 + u * v.height,
            v.center.z + Math.sin(angle) * radius);
        }
        strand.update(this.flowPoints, .12 + v.radius * .018, this.clock, fx * v.strength * (index ? .64 : .95),
          index ? 0x8ad4c8 : 0xe0ffff);
      }
    } else {
      for (const strand of this.vortexStrands) strand.hide();
    }

    const stepDt = Math.max(0.001, worldDt);
    for (let i = 0; i < WISP_POOL; i++) {
      const w = this.wisps[i];
      if (!w.active) continue;
      w.age += stepDt;
      if (w.age >= w.maxAge) {
        w.active = false;
        this.wispPos[i * 3 + 1] = -999;
        continue;
      }
      if (w.vortexCenter) {
        const rx = w.pos.x - w.vortexCenter.x;
        const rz = w.pos.z - w.vortexCenter.z;
        const r = Math.hypot(rx, rz);
        if (r > 0.1) {
          w.vel.x = (-rz / r) * 9 - (rx / r) * 1.6;
          w.vel.z = (rx / r) * 9 - (rz / r) * 1.6;
          w.vel.y = 3.2;
        }
      }
      w.pos.addScaledVector(w.vel, stepDt);
      this.wispPos[i * 3] = w.pos.x;
      this.wispPos[i * 3 + 1] = w.pos.y;
      this.wispPos[i * 3 + 2] = w.pos.z;
    }
    this.wispGeom.attributes.position.needsUpdate = true;
    this.wispMat.opacity = 0.34 * Math.max(0.25, fx);

    for (let i = this.gustBursts.length - 1; i >= 0; i--) {
      const b = this.gustBursts[i];
      b.age += stepDt;
      if (b.age >= b.dur) {
        this.group.remove(b.mesh);
        b.mat.dispose();
        this.gustBursts.splice(i, 1);
        continue;
      }
      const u = b.age / b.dur;
      b.mesh.position.addScaledVector(b.vel, stepDt);
      b.mesh.scale.addScalar(stepDt * 12);
      b.mat.opacity = 0.38 * (1 - u) * Math.max(0.25, fx);
    }
  }

  public clear(): void {
    this.previewRing.visible = false;
    this.shieldArc.visible = false;
    this.shieldFlow.hide();
    this.streamFlow.hide();
    for (const strand of this.vortexStrands) strand.hide();
    for (let i = 0; i < WISP_POOL; i++) {
      this.wisps[i].active = false;
      this.wispPos[i * 3 + 1] = -999;
    }
    this.wispGeom.attributes.position.needsUpdate = true;
    for (const b of this.gustBursts) {
      this.group.remove(b.mesh);
      b.mat.dispose();
    }
    this.gustBursts = [];
  }

  public dispose(): void {
    this.clear();
    this.wispGeom.dispose();
    this.wispMat.dispose();
    this.previewRing.geometry.dispose();
    this.previewMat.dispose();
    this.shieldArc.geometry.dispose();
    this.shieldMat.dispose();
    this.shieldFlow.dispose();
    this.streamFlow.dispose();
    for (const strand of this.vortexStrands) strand.dispose();
    this.burstRingGeom.dispose();
    this.group.removeFromParent();
  }
}
