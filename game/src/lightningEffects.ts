import * as THREE from 'three';

interface BoltSegment {
  a: THREE.Vector3;
  b: THREE.Vector3;
  radius: number;
  fork?: boolean;
}

interface ActiveBolt {
  segments: BoltSegment[];
  age: number;
  duration: number;
  intensity: number;
  coronaColor: number;
}

interface ActiveRing {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  age: number;
  duration: number;
  maxScale: number;
}

interface SparkParticle {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  maxAge: number;
}

const MAX_INSTANCED_SEGMENTS = 640;
const MAX_SPARKS = 260;
const UP = new THREE.Vector3(0, 1, 0);

function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

export function generateProceduralBolt(
  start: THREE.Vector3,
  end: THREE.Vector3,
  seed: number,
  options?: {
    subdivisions?: number;
    jitterRatio?: number;
    baseRadius?: number;
    branchCount?: number;
    maxSegments?: number;
  }
): BoltSegment[] {
  const rng = mulberry32(seed);
  const subdivs = THREE.MathUtils.clamp(options?.subdivisions ?? 4, 2, 5);
  const jitterRatio = options?.jitterRatio ?? 0.14;
  const baseRadius = options?.baseRadius ?? 0.022;
  const branchCount = THREE.MathUtils.clamp(options?.branchCount ?? 3, 0, 5);
  const maxSegs = options?.maxSegments ?? 64;

  const span = new THREE.Vector3().subVectors(end, start);
  const length = span.length();
  if (length < 0.05) return [];

  const dir = span.clone().divideScalar(length);
  const orthoA = new THREE.Vector3().crossVectors(dir, Math.abs(dir.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : UP).normalize();
  const orthoB = new THREE.Vector3().crossVectors(dir, orthoA).normalize();

  let points: THREE.Vector3[] = [start.clone(), end.clone()];
  let disp = length * jitterRatio;

  for (let level = 0; level < subdivs; level++) {
    if ((points.length - 1) * 2 > maxSegs) break;
    const next: THREE.Vector3[] = [points[0]];
    const count = points.length - 1;
    for (let i = 0; i < count; i++) {
      const a = points[i];
      const b = points[i + 1];
      const mid = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
      const tGlobal = (i + 0.5) / count;
      const taper = Math.sin(Math.PI * tGlobal);
      const ang = rng() * Math.PI * 2;
      const mag = (0.35 + rng() * 0.65) * disp * taper;
      mid.addScaledVector(orthoA, Math.cos(ang) * mag);
      mid.addScaledVector(orthoB, Math.sin(ang) * mag);
      next.push(mid, b);
    }
    points = next;
    disp *= 0.54;
  }

  const segments: BoltSegment[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const t = i / Math.max(1, points.length - 1);
    const radius = baseRadius * (1.0 - t * 0.25);
    segments.push({ a: points[i], b: points[i + 1], radius });
  }

  // Forked secondary branches with decreasing length & width
  const innerCount = Math.max(1, points.length - 3);
  for (let b = 0; b < branchCount; b++) {
    const idx = 1 + Math.floor((0.15 + 0.65 * ((b + 0.5) / branchCount) + (rng() - 0.5) * 0.1) * innerCount);
    const root = points[THREE.MathUtils.clamp(idx, 1, points.length - 2)];
    const remaining = (1 - idx / points.length) * length;
    const branchLen = THREE.MathUtils.clamp(remaining * (0.28 + rng() * 0.34), 0.45, Math.min(8.5, length * 0.48));
    const spreadAng = rng() * Math.PI * 2;
    const branchDir = dir
      .clone()
      .addScaledVector(orthoA, Math.cos(spreadAng) * (0.45 + rng() * 0.45))
      .addScaledVector(orthoB, Math.sin(spreadAng) * (0.45 + rng() * 0.45))
      .normalize();

    let bPts = [root.clone(), root.clone().addScaledVector(branchDir, branchLen)];
    let bDisp = branchLen * jitterRatio * 1.15;
    for (let lvl = 0; lvl < 2; lvl++) {
      const next: THREE.Vector3[] = [bPts[0]];
      for (let i = 0; i < bPts.length - 1; i++) {
        const m = new THREE.Vector3().addVectors(bPts[i], bPts[i + 1]).multiplyScalar(0.5);
        const ang = rng() * Math.PI * 2;
        m.addScaledVector(orthoA, Math.cos(ang) * bDisp);
        m.addScaledVector(orthoB, Math.sin(ang) * bDisp);
        next.push(m, bPts[i + 1]);
      }
      bPts = next;
      bDisp *= 0.55;
    }

    for (let i = 0; i < bPts.length - 1 && segments.length < maxSegs; i++) {
      const taper = 1 - i / bPts.length;
      segments.push({
        a: bPts[i],
        b: bPts[i + 1],
        radius: baseRadius * (0.56 * taper + 0.18),
        fork: true,
      });
    }

    // Secondary micro-fork from branch midpoint for crisp fractal silhouette
    if (bPts.length >= 3 && segments.length < maxSegs - 4) {
      const twigRoot = bPts[Math.floor(bPts.length * 0.5)];
      const twigAng = rng() * Math.PI * 2;
      const twigDir = branchDir
        .clone()
        .addScaledVector(orthoA, Math.cos(twigAng) * 0.65)
        .addScaledVector(orthoB, Math.sin(twigAng) * 0.65)
        .normalize();
      const twigLen = branchLen * (0.38 + rng() * 0.25);
      const twigMid = twigRoot.clone().addScaledVector(twigDir, twigLen * 0.5)
        .addScaledVector(orthoA, (rng() - 0.5) * twigLen * 0.32);
      const twigEnd = twigRoot.clone().addScaledVector(twigDir, twigLen);
      segments.push(
        { a: twigRoot.clone(), b: twigMid, radius: baseRadius * 0.32, fork: true },
        { a: twigMid, b: twigEnd, radius: baseRadius * 0.16, fork: true }
      );
    }
  }

  return segments;
}

export class LightningEffects {
  private readonly scene: THREE.Scene;
  private readonly group = new THREE.Group();

  private readonly segGeom: THREE.CylinderGeometry;
  private readonly coreMat: THREE.MeshBasicMaterial;
  private readonly coronaMat: THREE.MeshBasicMaterial;
  private readonly coreInstanced: THREE.InstancedMesh;
  private readonly coronaInstanced: THREE.InstancedMesh;

  private readonly bolts: ActiveBolt[] = [];
  private sustainedSegments: BoltSegment[] = [];
  private sustainedActive = false;
  private sustainedIntensity = 1.0;

  private readonly rings: ActiveRing[] = [];
  private readonly ringGeom = new THREE.RingGeometry(0.76, 1.0, 36);

  private readonly previewGroup = new THREE.Group();
  private readonly previewRing: THREE.Mesh;
  private readonly previewRingMat: THREE.MeshBasicMaterial;
  private readonly previewPillar: THREE.Mesh;
  private readonly previewPillarMat: THREE.MeshBasicMaterial;

  private readonly flashLight: THREE.PointLight;
  private flashLightAge = 0;
  private flashLightDur = 0.16;
  private flashLightPeak = 0;

  private readonly sparks: SparkParticle[] = [];
  private readonly sparkPos: Float32Array;
  private readonly sparkCol: Float32Array;
  private readonly sparkGeom: THREE.BufferGeometry;
  private readonly sparkPoints: THREE.Points;

  private readonly tmpMid = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpMat = new THREE.Matrix4();
  private readonly tmpCol = new THREE.Color();

  constructor(scene: THREE.Scene, sparkSprite?: THREE.Texture) {
    this.scene = scene;
    this.group.name = 'LightningEffects';

    this.segGeom = new THREE.CylinderGeometry(1, 1, 1, 5, 1, true);
    this.coreMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(1.85, 1.92, 2.25),
      transparent: true,
      opacity: 0.98,
      depthWrite: false,
      toneMapped: false,
    });
    this.coronaMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0.95, 1.12, 1.95),
      transparent: true,
      opacity: 0.52,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });

    this.coreInstanced = new THREE.InstancedMesh(this.segGeom, this.coreMat, MAX_INSTANCED_SEGMENTS);
    this.coronaInstanced = new THREE.InstancedMesh(this.segGeom, this.coronaMat, MAX_INSTANCED_SEGMENTS);
    this.coreInstanced.frustumCulled = false;
    this.coronaInstanced.frustumCulled = false;
    this.coreInstanced.count = 0;
    this.coronaInstanced.count = 0;
    this.coreInstanced.renderOrder = 6;
    this.coronaInstanced.renderOrder = 5;
    this.group.add(this.coronaInstanced, this.coreInstanced);

    // Sky strike preview ring & subtle vertical beam guide
    this.previewRingMat = new THREE.MeshBasicMaterial({
      color: 0xaebdff,
      transparent: true,
      opacity: 0.65,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.previewRing = new THREE.Mesh(new THREE.RingGeometry(0.84, 1.0, 42), this.previewRingMat);
    this.previewRing.rotation.x = -Math.PI / 2;

    this.previewPillarMat = new THREE.MeshBasicMaterial({
      color: 0x8eaaff,
      transparent: true,
      opacity: 0.22,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.previewPillar = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.24, 24, 10, 1, true), this.previewPillarMat);
    this.previewPillar.position.y = 12;
    this.previewGroup.add(this.previewRing, this.previewPillar);
    this.previewGroup.visible = false;
    this.group.add(this.previewGroup);

    this.flashLight = new THREE.PointLight(0xa5bfff, 0, 26, 1.8);
    this.group.add(this.flashLight);

    this.sparkPos = new Float32Array(MAX_SPARKS * 3);
    this.sparkCol = new Float32Array(MAX_SPARKS * 3);
    for (let i = 0; i < MAX_SPARKS; i++) {
      this.sparks.push({
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        age: 0,
        maxAge: 0.4,
      });
      this.sparkPos[i * 3 + 1] = -999;
      this.sparkCol[i * 3] = 0.85;
      this.sparkCol[i * 3 + 1] = 0.92;
      this.sparkCol[i * 3 + 2] = 1.0;
    }
    this.sparkGeom = new THREE.BufferGeometry();
    this.sparkGeom.setAttribute('position', new THREE.BufferAttribute(this.sparkPos, 3));
    this.sparkGeom.setAttribute('color', new THREE.BufferAttribute(this.sparkCol, 3));
    const sparkMat = new THREE.PointsMaterial({
      size: sparkSprite ? 0.26 : 0.11,
      map: sparkSprite ?? null,
      vertexColors: true,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    });
    this.sparkPoints = new THREE.Points(this.sparkGeom, sparkMat);
    this.sparkPoints.frustumCulled = false;
    this.sparkPoints.renderOrder = 6;
    this.group.add(this.sparkPoints);

    this.scene.add(this.group);
  }

  public spawnBolt(
    start: THREE.Vector3,
    end: THREE.Vector3,
    seed: number,
    options?: {
      subdivisions?: number;
      jitterRatio?: number;
      baseRadius?: number;
      branchCount?: number;
      duration?: number;
      intensity?: number;
      coronaColor?: number;
    }
  ): void {
    const segments = generateProceduralBolt(start, end, seed, options);
    if (segments.length === 0) return;
    if (this.bolts.length >= 24) this.bolts.shift();
    this.bolts.push({
      segments,
      age: 0,
      duration: options?.duration ?? 0.13,
      intensity: options?.intensity ?? 1.0,
      coronaColor: options?.coronaColor ?? 0x7b9cff,
    });
  }

  public setSustainedArc(
    active: boolean,
    start?: THREE.Vector3,
    end?: THREE.Vector3,
    seed = 1,
    intensity = 1,
    reducedFlashes = false
  ): void {
    this.sustainedActive = active && !!start && !!end;
    this.sustainedIntensity = intensity;
    if (!this.sustainedActive || !start || !end) {
      this.sustainedSegments.length = 0;
      return;
    }
    this.sustainedSegments = generateProceduralBolt(start, end, seed, {
      subdivisions: 4,
      jitterRatio: reducedFlashes ? 0.075 : 0.13,
      baseRadius: 0.02,
      branchCount: 2,
      maxSegments: 32,
    });
  }

  public spawnSparks(center: THREE.Vector3, count: number, speed = 5.5, colorHex = 0xa8c8ff): void {
    const col = new THREE.Color(colorHex);
    let spawned = 0;
    for (let i = 0; i < MAX_SPARKS && spawned < count; i++) {
      const p = this.sparks[i];
      if (p.active) continue;
      p.active = true;
      p.age = 0;
      p.maxAge = 0.22 + Math.random() * 0.22;
      p.pos.copy(center);
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.random() * Math.PI * 0.72;
      const s = speed * (0.45 + Math.random() * 0.75);
      p.vel.set(
        Math.cos(theta) * Math.sin(phi) * s,
        Math.abs(Math.cos(phi)) * s * 0.9 + 1.2,
        Math.sin(theta) * Math.sin(phi) * s
      );
      this.sparkCol[i * 3] = col.r;
      this.sparkCol[i * 3 + 1] = col.g;
      this.sparkCol[i * 3 + 2] = col.b;
      spawned++;
    }
    if (spawned > 0) {
      (this.sparkGeom.attributes.color as THREE.BufferAttribute).needsUpdate = true;
    }
  }

  public spawnShockRing(
    pos: THREE.Vector3,
    normal: THREE.Vector3,
    maxScale: number,
    duration = 0.26,
    colorHex = 0x99b6ff
  ): void {
    if (this.rings.length >= 10) {
      const old = this.rings.shift()!;
      this.group.remove(old.mesh);
      old.mat.dispose();
    }
    const mat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.78,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.ringGeom, mat);
    mesh.position.copy(pos).addScaledVector(normal, 0.04);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal.clone().normalize());
    mesh.quaternion.copy(q);
    mesh.scale.setScalar(0.2);
    this.group.add(mesh);
    this.rings.push({ mesh, mat, age: 0, duration, maxScale });
  }

  public triggerLightFlash(pos: THREE.Vector3, intensity: number, duration = 0.16, reducedFlashes = false): void {
    if (reducedFlashes) return;
    this.flashLight.position.copy(pos);
    this.flashLightPeak = THREE.MathUtils.clamp(intensity, 0.5, 6.0);
    this.flashLightDur = duration;
    this.flashLightAge = duration;
  }

  public updateSkyPreview(visible: boolean, pos?: THREE.Vector3, radius = 3.5, valid = true): void {
    this.previewGroup.visible = visible && !!pos;
    if (!visible || !pos) return;
    this.previewGroup.position.copy(pos);
    this.previewGroup.position.y += 0.06;
    this.previewRing.scale.setScalar(radius);
    this.previewRingMat.color.setHex(valid ? 0xaec2ff : 0xf08c7a);
    this.previewRingMat.opacity = valid ? 0.72 : 0.65;
    this.previewPillar.visible = valid;
    this.previewPillarMat.color.setHex(valid ? 0x8eaaff : 0xf08c7a);
  }

  public update(realDt: number, reducedFlashes = false): void {
    // Update transient bolts
    for (let i = this.bolts.length - 1; i >= 0; i--) {
      const b = this.bolts[i];
      b.age += realDt;
      if (b.age >= b.duration) {
        this.bolts.splice(i, 1);
      }
    }

    // Write active segments into pooled instanced meshes
    let idx = 0;
    const writeSegments = (segs: BoltSegment[], widthMul: number, coronaColor: number, phase: number) => {
      this.tmpCol.setHex(coronaColor).multiplyScalar(reducedFlashes ? 1 : 1.42);
      for (const s of segs) {
        if (idx >= MAX_INSTANCED_SEGMENTS) break;
        this.tmpDir.subVectors(s.b, s.a);
        const len = this.tmpDir.length();
        if (len < 1e-4) continue;
        this.tmpMid.addVectors(s.a, s.b).multiplyScalar(0.5);
        this.tmpDir.divideScalar(len);
        this.tmpQuat.setFromUnitVectors(UP, this.tmpDir);

        const pulse = s.fork ? Math.max(.14, 1 - phase * 1.45) : Math.max(.24, 1 - phase * .52);
        const rCore = Math.max(.0028, s.radius * widthMul * pulse * (reducedFlashes ? .78 : 1));
        this.tmpScale.set(rCore, len + rCore * 0.4, rCore);
        this.tmpMat.compose(this.tmpMid, this.tmpQuat, this.tmpScale);
        this.coreInstanced.setMatrixAt(idx, this.tmpMat);

        const rCorona = rCore * (reducedFlashes ? 1.8 : s.fork ? 2.45 : 3.7);
        this.tmpScale.set(rCorona, len + rCorona * 0.3, rCorona);
        this.tmpMat.compose(this.tmpMid, this.tmpQuat, this.tmpScale);
        this.coronaInstanced.setMatrixAt(idx, this.tmpMat);
        this.coronaInstanced.setColorAt(idx, this.tmpCol);
        idx++;
      }
    };

    for (const b of this.bolts) {
      const life = Math.max(0, 1 - b.age / b.duration);
      const fade = reducedFlashes ? Math.pow(life, 0.7) : life;
      writeSegments(b.segments, fade * b.intensity, b.coronaColor, 1 - life);
    }

    if (this.sustainedActive && this.sustainedSegments.length > 0) {
      writeSegments(this.sustainedSegments, 0.9 * this.sustainedIntensity, 0x6f94ff, .15);
    }

    this.coreInstanced.count = idx;
    this.coronaInstanced.count = idx;
    this.coreInstanced.instanceMatrix.needsUpdate = true;
    this.coronaInstanced.instanceMatrix.needsUpdate = true;
    if (this.coronaInstanced.instanceColor) this.coronaInstanced.instanceColor.needsUpdate = true;

    // Update shock rings
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      r.age += realDt;
      if (r.age >= r.duration) {
        this.group.remove(r.mesh);
        r.mat.dispose();
        this.rings.splice(i, 1);
        continue;
      }
      const t = r.age / r.duration;
      const ease = 1 - Math.pow(1 - t, 3);
      r.mesh.scale.setScalar(THREE.MathUtils.lerp(0.25, r.maxScale, ease));
      r.mat.opacity = (1 - t) * (reducedFlashes ? 0.45 : 0.78);
    }

    // Update point light pulse
    if (this.flashLightAge > 0) {
      this.flashLightAge = Math.max(0, this.flashLightAge - realDt);
      const t = this.flashLightAge / Math.max(0.01, this.flashLightDur);
      this.flashLight.intensity = this.flashLightPeak * t * t;
    } else {
      this.flashLight.intensity = 0;
    }

    // Update sparks
    let activeSparks = false;
    for (let i = 0; i < MAX_SPARKS; i++) {
      const p = this.sparks[i];
      if (!p.active) continue;
      p.age += realDt;
      if (p.age >= p.maxAge) {
        p.active = false;
        this.sparkPos[i * 3 + 1] = -999;
        continue;
      }
      activeSparks = true;
      p.vel.y -= 14.5 * realDt;
      p.vel.multiplyScalar(Math.exp(-2.8 * realDt));
      p.pos.addScaledVector(p.vel, realDt);
      this.sparkPos[i * 3] = p.pos.x;
      this.sparkPos[i * 3 + 1] = p.pos.y;
      this.sparkPos[i * 3 + 2] = p.pos.z;
    }
    if (activeSparks) {
      (this.sparkGeom.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    }
  }

  public clear(): void {
    this.bolts.length = 0;
    this.sustainedActive = false;
    this.sustainedSegments.length = 0;
    this.coreInstanced.count = 0;
    this.coronaInstanced.count = 0;
    this.previewGroup.visible = false;
    this.flashLightAge = 0;
    this.flashLight.intensity = 0;
    for (const r of this.rings) {
      this.group.remove(r.mesh);
      r.mat.dispose();
    }
    this.rings.length = 0;
    for (let i = 0; i < MAX_SPARKS; i++) {
      this.sparks[i].active = false;
      this.sparkPos[i * 3 + 1] = -999;
    }
    (this.sparkGeom.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  }

  public dispose(): void {
    this.clear();
    this.segGeom.dispose();
    this.coreMat.dispose();
    this.coronaMat.dispose();
    this.ringGeom.dispose();
    this.previewRing.geometry.dispose();
    this.previewRingMat.dispose();
    this.previewPillar.geometry.dispose();
    this.previewPillarMat.dispose();
    this.sparkGeom.dispose();
    (this.sparkPoints.material as THREE.Material).dispose();
    this.scene.remove(this.group);
  }
}
