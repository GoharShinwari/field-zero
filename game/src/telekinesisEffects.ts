import * as THREE from 'three';

interface ContourRing {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
}

interface StreakFx {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  age: number;
  duration: number;
  vel: THREE.Vector3;
}

const MOTE_COUNT = 120;

export class TelekinesisEffects {
  private scene: THREE.Scene;
  private group = new THREE.Group();

  private hoverRing: ContourRing;
  private heldRings: ContourRing[] = [];
  private candidateRings: ContourRing[] = [];

  private fieldSphere: THREE.LineSegments;
  private fieldMat: THREE.LineBasicMaterial;
  private fieldPulseRing: THREE.Mesh;
  private fieldPulseMat: THREE.MeshBasicMaterial;

  private streaks: StreakFx[] = [];
  private streakGeom: THREE.CylinderGeometry;

  private motesGeom: THREE.BufferGeometry;
  private motesMat: THREE.PointsMaterial;
  private motesPos = new Float32Array(MOTE_COUNT * 3);
  private motesClock = 0;

  constructor(scene: THREE.Scene, smokeTex: THREE.Texture) {
    this.scene = scene;
    this.scene.add(this.group);

    const makeRing = (color: number, opacity: number): ContourRing => {
      const geom = new THREE.RingGeometry(0.86, 1.0, 32);
      geom.rotateX(-Math.PI / 2);
      const mat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const mesh = new THREE.Mesh(geom, mat);
      mesh.visible = false;
      mesh.renderOrder = 4;
      this.group.add(mesh);
      return { mesh, mat };
    };

    this.hoverRing = makeRing(0xdcc8ff, 0.65);
    for (let i = 0; i < 12; i++) {
      this.heldRings.push(makeRing(0xc69eff, 0.85));
      this.candidateRings.push(makeRing(0x9ce8ff, 0.72));
    }

    const sphereBase = new THREE.SphereGeometry(1, 18, 12);
    const wireGeom = new THREE.WireframeGeometry(sphereBase);
    sphereBase.dispose();
    this.fieldMat = new THREE.LineBasicMaterial({
      color: 0xc4adff,
      transparent: true,
      opacity: 0.24,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.fieldSphere = new THREE.LineSegments(wireGeom, this.fieldMat);
    this.fieldSphere.visible = false;
    this.fieldSphere.renderOrder = 3;
    this.group.add(this.fieldSphere);

    const pulseGeom = new THREE.RingGeometry(0.88, 1.0, 40);
    pulseGeom.rotateX(-Math.PI / 2);
    this.fieldPulseMat = new THREE.MeshBasicMaterial({
      color: 0xd9cbff,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.fieldPulseRing = new THREE.Mesh(pulseGeom, this.fieldPulseMat);
    this.fieldPulseRing.visible = false;
    this.group.add(this.fieldPulseRing);

    this.streakGeom = new THREE.CylinderGeometry(0.035, 0.14, 1.8, 8, 1, true);
    this.streakGeom.rotateX(Math.PI / 2);

    this.motesGeom = new THREE.BufferGeometry();
    for (let i = 0; i < MOTE_COUNT; i++) {
      this.motesPos[i * 3 + 1] = -999;
    }
    this.motesGeom.setAttribute('position', new THREE.BufferAttribute(this.motesPos, 3));
    this.motesMat = new THREE.PointsMaterial({
      color: 0xd4c2ff,
      map: smokeTex,
      size: 0.16,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const points = new THREE.Points(this.motesGeom, this.motesMat);
    points.frustumCulled = false;
    points.renderOrder = 5;
    this.group.add(points);
  }

  public spawnThrowStreak(pos: THREE.Vector3, dir: THREE.Vector3, intensity: number): void {
    if (intensity <= 0.05 || this.streaks.length >= 16) return;
    const mat = new THREE.MeshBasicMaterial({
      color: 0xdccbff,
      transparent: true,
      opacity: 0.45 * intensity,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const mesh = new THREE.Mesh(this.streakGeom, mat);
    mesh.position.copy(pos);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir.clone().normalize());
    this.group.add(mesh);
    this.streaks.push({
      mesh,
      mat,
      age: 0,
      duration: 0.22,
      vel: dir.clone().normalize().multiplyScalar(14),
    });
  }

  public update(
    dt: number,
    camera: THREE.Camera,
    params: {
      mode: 'direct' | 'field';
      hover?: { pos: THREE.Vector3; radius: number; eligible: boolean };
      held: { pos: THREE.Vector3; radius: number; strain: number }[];
      candidates: { pos: THREE.Vector3; radius: number }[];
      charge: number;
      field?: { pos: THREE.Vector3; radius: number; polarity: 'idle' | 'repel' | 'attract' };
      intensity: number;
      reducedEffects: boolean;
    }
  ): void {
    this.motesClock += dt;
    const fx = params.reducedEffects ? params.intensity * 0.35 : params.intensity;

    if (params.mode === 'direct' && params.hover && params.candidates.length === 0) {
      this.hoverRing.mesh.visible = true;
      this.hoverRing.mesh.position.copy(params.hover.pos);
      this.hoverRing.mesh.lookAt(camera.position);
      this.hoverRing.mesh.rotateX(Math.PI / 2);
      const s = Math.max(0.28, params.hover.radius * 0.92);
      this.hoverRing.mesh.scale.setScalar(s);
      this.hoverRing.mat.color.setHex(params.hover.eligible ? 0xd9cbff : 0xe88b7d);
      this.hoverRing.mat.opacity = (params.hover.eligible ? 0.48 : 0.35) * Math.max(0.3, fx);
    } else {
      this.hoverRing.mesh.visible = false;
    }

    for (let i = 0; i < this.heldRings.length; i++) {
      const ring = this.heldRings[i];
      const item = params.held[i];
      if (!item) {
        ring.mesh.visible = false;
        continue;
      }
      ring.mesh.visible = true;
      ring.mesh.position.copy(item.pos);
      ring.mesh.lookAt(camera.position);
      ring.mesh.rotateX(Math.PI / 2);
      const pulse = 1 + Math.sin(this.motesClock * (4 + params.charge * 8) + i) * 0.045;
      ring.mesh.scale.setScalar(Math.max(0.32, item.radius * 0.96) * pulse);
      ring.mat.color.setHex(
        item.strain > 0.45 ? 0xf2b37c : params.charge > 0.1 ? 0xe7dbff : 0xb799ff
      );
      ring.mat.opacity = (0.42 + params.charge * 0.36) * Math.max(0.35, fx);
    }

    for (let i = 0; i < this.candidateRings.length; i++) {
      const ring = this.candidateRings[i];
      const item = params.candidates[i];
      if (!item) {
        ring.mesh.visible = false;
        continue;
      }
      ring.mesh.visible = true;
      ring.mesh.position.copy(item.pos);
      ring.mesh.lookAt(camera.position);
      ring.mesh.rotateX(Math.PI / 2);
      ring.mesh.scale.setScalar(Math.max(0.3, item.radius * 0.92));
      ring.mat.opacity = 0.55 * Math.max(0.35, fx);
    }

    if (params.mode === 'field' && params.field) {
      this.fieldSphere.visible = true;
      this.fieldSphere.position.copy(params.field.pos);
      this.fieldSphere.scale.setScalar(params.field.radius);
      this.fieldSphere.rotation.y += dt * (params.field.polarity === 'idle' ? 0.28 : 1.15);
      const col =
        params.field.polarity === 'repel'
          ? 0xf0c79c
          : params.field.polarity === 'attract'
            ? 0xa48cff
            : 0xc4adff;
      this.fieldMat.color.setHex(col);
      this.fieldMat.opacity =
        (params.field.polarity === 'idle' ? 0.16 : 0.34) * Math.max(0.3, fx);

      if (params.field.polarity !== 'idle' && !params.reducedEffects) {
        this.fieldPulseRing.visible = true;
        const phase = (this.motesClock * 1.8) % 1;
        const t = params.field.polarity === 'attract' ? 1 - phase : phase;
        this.fieldPulseRing.position.copy(params.field.pos);
        this.fieldPulseRing.scale.setScalar(Math.max(0.25, params.field.radius * t));
        this.fieldPulseMat.color.setHex(col);
        this.fieldPulseMat.opacity = Math.sin(phase * Math.PI) * 0.38 * fx;
      } else {
        this.fieldPulseRing.visible = false;
      }
    } else {
      this.fieldSphere.visible = false;
      this.fieldPulseRing.visible = false;
    }

    // Orbiting silver-violet motes around held items
    let activeMotes = 0;
    if (params.held.length > 0 && fx > 0.05 && !params.reducedEffects) {
      const perTarget = Math.max(4, Math.floor(MOTE_COUNT / params.held.length));
      for (let t = 0; t < params.held.length; t++) {
        const item = params.held[t];
        const rBase = Math.max(0.32, item.radius * 0.95);
        for (let k = 0; k < perTarget && activeMotes < MOTE_COUNT; k++) {
          const ang = this.motesClock * (1.8 + (k % 3) * 0.65) + (k / perTarget) * Math.PI * 2 + t * 1.3;
          const elev = Math.sin(this.motesClock * 2.2 + k * 0.9) * rBase * 0.45;
          const rad = rBase * (0.85 + 0.25 * Math.sin(this.motesClock * 1.4 + k));
          this.motesPos[activeMotes * 3] = item.pos.x + Math.cos(ang) * rad;
          this.motesPos[activeMotes * 3 + 1] = item.pos.y + elev;
          this.motesPos[activeMotes * 3 + 2] = item.pos.z + Math.sin(ang) * rad;
          activeMotes++;
        }
      }
      this.motesMat.opacity = (0.38 + params.charge * 0.34) * fx;
    } else {
      this.motesMat.opacity = 0;
    }
    for (let i = activeMotes; i < MOTE_COUNT; i++) {
      this.motesPos[i * 3 + 1] = -999;
    }
    this.motesGeom.attributes.position.needsUpdate = true;

    for (let i = this.streaks.length - 1; i >= 0; i--) {
      const s = this.streaks[i];
      s.age += dt;
      if (s.age >= s.duration) {
        this.group.remove(s.mesh);
        s.mat.dispose();
        this.streaks.splice(i, 1);
        continue;
      }
      s.mesh.position.addScaledVector(s.vel, dt);
      const u = 1 - s.age / s.duration;
      s.mat.opacity = 0.45 * u * Math.max(0.25, fx);
      s.mesh.scale.set(1 + (1 - u) * 0.5, 1 + (1 - u) * 0.5, 1 + (1 - u) * 0.8);
    }
  }

  public clear(): void {
    this.hoverRing.mesh.visible = false;
    this.fieldSphere.visible = false;
    this.fieldPulseRing.visible = false;
    for (const r of this.heldRings) r.mesh.visible = false;
    for (const r of this.candidateRings) r.mesh.visible = false;
    for (const s of this.streaks) {
      this.group.remove(s.mesh);
      s.mat.dispose();
    }
    this.streaks = [];
    for (let i = 0; i < MOTE_COUNT; i++) {
      this.motesPos[i * 3 + 1] = -999;
    }
    this.motesGeom.attributes.position.needsUpdate = true;
  }

  public dispose(): void {
    this.clear();
    this.hoverRing.mesh.geometry.dispose();
    this.hoverRing.mat.dispose();
    for (const r of this.heldRings) {
      r.mesh.geometry.dispose();
      r.mat.dispose();
    }
    for (const r of this.candidateRings) {
      r.mesh.geometry.dispose();
      r.mat.dispose();
    }
    this.fieldSphere.geometry.dispose();
    this.fieldMat.dispose();
    this.fieldPulseRing.geometry.dispose();
    this.fieldPulseMat.dispose();
    this.streakGeom.dispose();
    this.group.removeFromParent();
  }
}
