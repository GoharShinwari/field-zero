import * as THREE from 'three';
import { PropMaterialKind } from './config';

const FIREBALL_VERT = /* glsl */ `
  varying vec3 vNormalDir;
  varying vec3 vObjPos;
  varying vec3 vViewDir;
  void main() {
    vNormalDir = normalize(normalMatrix * normal);
    vObjPos = position;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vViewDir = normalize(-mvPos.xyz);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const FIREBALL_FRAG = /* glsl */ `
  uniform float uLife;
  uniform float uSeed;
  uniform float uOpacity;
  varying vec3 vNormalDir;
  varying vec3 vObjPos;
  varying vec3 vViewDir;

  float hash(vec3 p) {
    p = fract(p * 0.3183099 + vec3(0.11, 0.17, 0.23));
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }

  float vnoise(vec3 x) {
    vec3 i = floor(x);
    vec3 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(hash(i + vec3(0,0,0)), hash(i + vec3(1,0,0)), f.x),
          mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
      mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x),
          mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z
    );
  }

  void main() {
    float ndv = clamp(abs(dot(normalize(vNormalDir), normalize(vViewDir))), 0.0, 1.0);
    vec3 p = normalize(vObjPos) * 3.1 + vec3(uSeed, -uLife * 3.2, uSeed * 0.7);
    float n1 = vnoise(p);
    float n2 = vnoise(p * 2.3 + vec3(1.7));
    float turb = clamp(n1 * 0.65 + n2 * 0.35, 0.0, 1.0);

    // Core heat fades smoothly from blinding white-amber -> blazing orange-red -> charred soot veins
    float heat = clamp(uLife * 1.15 + turb * 0.42 - (1.0 - ndv) * 0.35, 0.0, 1.0);
    vec3 soot = vec3(0.16, 0.06, 0.04);
    vec3 flameRed = vec3(1.18, 0.28, 0.06);
    vec3 plasmaOrange = vec3(1.48, 0.78, 0.24);
    vec3 coreWhite = vec3(1.85, 1.65, 1.32);

    vec3 col = mix(soot, flameRed, smoothstep(0.18, 0.48, heat));
    col = mix(col, plasmaOrange, smoothstep(0.45, 0.76, heat));
    col = mix(col, coreWhite, smoothstep(0.74, 0.96, heat));

    float edgeFade = smoothstep(0.0, 0.48, ndv);
    float alpha = uOpacity * (0.45 + 0.55 * turb) * edgeFade;
    if (alpha < 0.015) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

interface CoreFlash {
  active: boolean;
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  age: number;
  duration: number;
  peakScale: number;
  baseOpacity: number;
}

interface FireballWave {
  active: boolean;
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  age: number;
  duration: number;
  startScale: number;
  endScale: number;
  baseOpacity: number;
}

interface ShockWave {
  active: boolean;
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  age: number;
  duration: number;
  startScale: number;
  endScale: number;
  baseOpacity: number;
}

interface DustPuff {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  maxAge: number;
}

const MAX_PUFFS = 260;
const FLASH_POOL_SIZE = 10;
const SHELL_POOL_SIZE = 10;
const RING_POOL_SIZE = 24;
const UP = new THREE.Vector3(0, 1, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);

export class ExplosionEffects {
  private readonly scene: THREE.Scene;
  private readonly group = new THREE.Group();

  private readonly sphereGeom = new THREE.SphereGeometry(1, 18, 12);
  private readonly ringGeom = new THREE.RingGeometry(0.84, 1.0, 42);
  private readonly markerGeom = new THREE.OctahedronGeometry(0.16, 0);
  private readonly markerRingGeom = new THREE.RingGeometry(0.24, 0.3, 24);

  private readonly flashes: CoreFlash[] = [];
  private readonly shells: FireballWave[] = [];
  private readonly rings: ShockWave[] = [];
  private readonly light: THREE.PointLight;
  private lightAge = 0;
  private lightDur = 0.14;
  private lightPeak = 0;

  private readonly tmpVecA = new THREE.Vector3();
  private readonly tmpVecB = new THREE.Vector3();
  private readonly tmpVecC = new THREE.Vector3();
  private readonly tmpVecD = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpCol = new THREE.Color();

  // Aim preview (sphere or directional cone)
  private readonly previewSphere: THREE.Mesh;
  private readonly previewSphereMat: THREE.MeshBasicMaterial;
  private readonly previewRing: THREE.Mesh;
  private readonly previewRingMat: THREE.MeshBasicMaterial;
  private readonly previewCone: THREE.Mesh;
  private readonly previewConeMat: THREE.MeshBasicMaterial;

  // Placed charge markers (pooled up to 6)
  private readonly markerPool: {
    group: THREE.Group;
    core: THREE.Mesh;
    ring: THREE.Mesh;
    coreMat: THREE.MeshBasicMaterial;
    ringMat: THREE.MeshBasicMaterial;
  }[] = [];

  // Rolling smoke/dust particles
  private readonly puffs: DustPuff[] = [];
  private readonly puffPos: Float32Array;
  private readonly puffCol: Float32Array;
  private readonly puffGeom: THREE.BufferGeometry;
  private readonly puffPoints: THREE.Points;

  constructor(scene: THREE.Scene, smokeSprite?: THREE.Texture) {
    this.scene = scene;
    this.group.name = 'ExplosionEffects';

    this.light = new THREE.PointLight(0xffb478, 0, 28, 1.7);
    this.group.add(this.light);

    this.previewSphereMat = new THREE.MeshBasicMaterial({
      color: 0xffb37d,
      transparent: true,
      opacity: 0.16,
      wireframe: true,
      depthWrite: false,
    });
    this.previewSphere = new THREE.Mesh(this.sphereGeom, this.previewSphereMat);
    this.previewSphere.visible = false;

    this.previewRingMat = new THREE.MeshBasicMaterial({
      color: 0xffc899,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.previewRing = new THREE.Mesh(this.ringGeom, this.previewRingMat);
    this.previewRing.rotation.x = -Math.PI / 2;
    this.previewRing.visible = false;

    const coneGeom = new THREE.ConeGeometry(1, 1, 20, 1, true);
    coneGeom.translate(0, -0.5, 0);
    coneGeom.rotateX(Math.PI / 2); // Tip at origin, opening along +Z
    this.previewConeMat = new THREE.MeshBasicMaterial({
      color: 0xffb37d,
      transparent: true,
      opacity: 0.18,
      wireframe: true,
      depthWrite: false,
    });
    this.previewCone = new THREE.Mesh(coneGeom, this.previewConeMat);
    this.previewCone.visible = false;

    this.group.add(this.previewSphere, this.previewRing, this.previewCone);

    for (let i = 0; i < 6; i++) {
      const g = new THREE.Group();
      const coreMat = new THREE.MeshBasicMaterial({
        color: 0xffbd87,
        transparent: true,
        opacity: 0.9,
      });
      const ringMat = new THREE.MeshBasicMaterial({
        color: 0xffdfc2,
        transparent: true,
        opacity: 0.72,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const core = new THREE.Mesh(this.markerGeom, coreMat);
      const ring = new THREE.Mesh(this.markerRingGeom, ringMat);
      ring.rotation.x = -Math.PI / 2;
      g.add(core, ring);
      g.visible = false;
      this.group.add(g);
      this.markerPool.push({ group: g, core, ring, coreMat, ringMat });
    }

    this.puffPos = new Float32Array(MAX_PUFFS * 3);
    this.puffCol = new Float32Array(MAX_PUFFS * 3);
    for (let i = 0; i < MAX_PUFFS; i++) {
      this.puffs.push({
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        age: 0,
        maxAge: 0.7,
      });
      this.puffPos[i * 3 + 1] = -999;
      this.puffCol[i * 3] = 0.75;
      this.puffCol[i * 3 + 1] = 0.68;
      this.puffCol[i * 3 + 2] = 0.6;
    }
    this.puffGeom = new THREE.BufferGeometry();
    this.puffGeom.setAttribute('position', new THREE.BufferAttribute(this.puffPos, 3));
    this.puffGeom.setAttribute('color', new THREE.BufferAttribute(this.puffCol, 3));
    const puffMat = new THREE.PointsMaterial({
      size: smokeSprite ? 0.68 : 0.25,
      map: smokeSprite ?? null,
      vertexColors: true,
      transparent: true,
      opacity: 0.72,
      alphaTest: smokeSprite ? 0.04 : 0,
      depthWrite: false,
      sizeAttenuation: true,
    });
    this.puffPoints = new THREE.Points(this.puffGeom, puffMat);
    this.puffPoints.frustumCulled = false;
    this.puffPoints.renderOrder = 4;
    this.group.add(this.puffPoints);

    // Pre-allocate pooled flash spheres, pressure shells, and rings to eliminate runtime material/mesh GC spikes
    for (let i = 0; i < FLASH_POOL_SIZE; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffe4c4,
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.sphereGeom, mat);
      mesh.visible = false;
      this.group.add(mesh);
      this.flashes.push({ active: false, mesh, mat, age: 0, duration: 0.055, peakScale: 1, baseOpacity: 0.85 });
    }
    for (let i = 0; i < SHELL_POOL_SIZE; i++) {
      const mat = new THREE.ShaderMaterial({
        uniforms: {
          uLife: { value: 1.0 },
          uSeed: { value: i * 1.37 },
          uOpacity: { value: 0.72 },
        },
        vertexShader: FIREBALL_VERT,
        fragmentShader: FIREBALL_FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(this.sphereGeom, mat);
      mesh.visible = false;
      this.group.add(mesh);
      this.shells.push({ active: false, mesh, mat, age: 0, duration: 0.34, startScale: 0.35, endScale: 4, baseOpacity: 0.78 });
    }
    for (let i = 0; i < RING_POOL_SIZE; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffe0c2,
        transparent: true,
        opacity: 0.78,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.ringGeom, mat);
      mesh.visible = false;
      this.group.add(mesh);
      this.rings.push({ active: false, mesh, mat, age: 0, duration: 0.25, startScale: 0.3, endScale: 4, baseOpacity: 0.78 });
    }

    this.scene.add(this.group);
  }

  private acquireFlash(): CoreFlash {
    let oldest = this.flashes[0];
    for (const f of this.flashes) {
      if (!f.active) return f;
      if (f.age > oldest.age) oldest = f;
    }
    return oldest;
  }

  private acquireWave<T extends { active: boolean; age: number }>(pool: T[]): T {
    let oldest = pool[0];
    for (const w of pool) {
      if (!w.active) return w;
      if (w.age > oldest.age) oldest = w;
    }
    return oldest;
  }

  public spawnBlast(
    pos: THREE.Vector3,
    normal: THREE.Vector3,
    radius: number,
    intensity: number,
    reducedFlashes: boolean,
    materialHint: PropMaterialKind = 'concrete',
    dustBudgetScale = 1.0
  ): void {
    // 1. Brief HDR blinding compression core flash (pooled)
    if (!reducedFlashes) {
      const f = this.acquireFlash();
      f.active = true;
      f.age = 0;
      f.duration = 0.068;
      f.peakScale = Math.max(1.05, radius * 0.48);
      f.baseOpacity = 0.92 * intensity;
      f.mat.color.setRGB(1.85, 1.55, 1.12);
      f.mat.opacity = f.baseOpacity;
      f.mesh.position.copy(pos);
      f.mesh.scale.setScalar(Math.max(0.45, radius * 0.26));
      f.mesh.visible = true;

      this.light.position.copy(pos);
      this.lightPeak = Math.min(7.5, 2.8 + radius * 0.45) * intensity;
      this.lightDur = 0.22;
      this.lightAge = 0.22;
    }

    // 2. Pooled turbulent plasma fireball sphere + staggered dual shock rings
    const shell = this.acquireWave(this.shells);
    shell.active = true;
    shell.age = 0;
    shell.duration = 0.30 + radius * 0.022;
    shell.startScale = 0.35;
    shell.endScale = radius * 0.88;
    shell.baseOpacity = (reducedFlashes ? .32 : .84) * intensity;
    shell.mat.uniforms.uLife.value = 1.0;
    shell.mat.uniforms.uSeed.value = (pos.x * 0.37 + pos.z * 0.71) % 10;
    shell.mat.uniforms.uOpacity.value = shell.baseOpacity;
    shell.mesh.position.copy(pos);
    shell.mesh.scale.setScalar(0.35);
    shell.mesh.visible = true;

    const ring = this.acquireWave(this.rings);
    this.tmpVecA.copy(normal).normalize();
    ring.active = true;
    ring.age = 0;
    ring.duration = 0.26 + radius * 0.015;
    ring.startScale = 0.3;
    ring.endScale = radius * 1.08;
    ring.baseOpacity = (reducedFlashes ? .36 : .78) * intensity;
    ring.mat.color.setHex(0xffe0c2);
    ring.mat.opacity = ring.baseOpacity;
    ring.mesh.position.copy(pos).addScaledVector(this.tmpVecA, 0.04);
    ring.mesh.quaternion.setFromUnitVectors(Z_AXIS, this.tmpVecA);
    ring.mesh.scale.setScalar(0.3);
    ring.mesh.visible = true;

    if (!reducedFlashes) {
      const innerRing = this.acquireWave(this.rings);
      innerRing.active = true;
      innerRing.age = 0;
      innerRing.duration = 0.16 + radius * 0.01;
      innerRing.startScale = 0.2;
      innerRing.endScale = radius * 0.72;
      innerRing.baseOpacity = 0.85 * intensity;
      innerRing.mat.color.setHex(0xfff0d6);
      innerRing.mat.opacity = innerRing.baseOpacity;
      innerRing.mesh.position.copy(pos).addScaledVector(this.tmpVecA, 0.1);
      innerRing.mesh.quaternion.copy(ring.mesh.quaternion);
      innerRing.mesh.scale.setScalar(0.2);
      innerRing.mesh.visible = true;
    }
    // 3. Material-palette dust/chalk/splinters/sparks
    this.spawnMaterialDust(pos, normal, radius, materialHint, intensity * dustBudgetScale);
  }

  public spawnDirectionalBlast(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    length: number,
    halfAngleRad: number,
    intensity: number,
    reducedFlashes: boolean
  ): void {
    const unit = this.tmpVecA.copy(dir).normalize();
    if (!reducedFlashes) {
      const f = this.acquireFlash();
      f.active = true;
      f.age = 0;
      f.duration = 0.05;
      f.peakScale = 0.85;
      f.baseOpacity = 0.78 * intensity;
      f.mat.color.setHex(0xffe6cc);
      f.mat.opacity = f.baseOpacity;
      f.mesh.position.copy(origin).addScaledVector(unit, 0.35);
      f.mesh.scale.setScalar(0.4);
      f.mesh.visible = true;
    }

    // Traveling pressure rings along the cone axis (pooled)
    this.tmpQuat.setFromUnitVectors(Z_AXIS, unit);
    const steps = [0.22, 0.48, 0.76];
    for (let i = 0; i < steps.length; i++) {
      const d = length * steps[i];
      const r = Math.tan(halfAngleRad) * d;
      const ring = this.acquireWave(this.rings);
      ring.active = true;
      ring.age = -i * 0.028;
      ring.duration = 0.24;
      ring.startScale = Math.max(0.3, r * 0.45);
      ring.endScale = Math.max(0.6, r);
      ring.baseOpacity = (reducedFlashes ? 0.36 : 0.7) * (1 - i * 0.16) * intensity;
      ring.mat.color.setHex(0xffcda1);
      ring.mat.opacity = 0;
      ring.mesh.position.copy(origin).addScaledVector(unit, d);
      ring.mesh.quaternion.copy(this.tmpQuat);
      ring.mesh.scale.setScalar(ring.startScale);
      ring.mesh.visible = i === 0;
    }

    // Cone dust plumes
    const count = Math.round(28 * intensity);
    let spawned = 0;
    const perpA = this.tmpVecB.crossVectors(unit, UP);
    if (perpA.lengthSq() < 0.01) perpA.set(1, 0, 0);
    perpA.normalize();
    const perpB = this.tmpVecC.crossVectors(unit, perpA).normalize();

    for (let i = 0; i < MAX_PUFFS && spawned < count; i++) {
      const p = this.puffs[i];
      if (p.active) continue;
      p.active = true;
      p.age = 0;
      p.maxAge = 0.42 + Math.random() * 0.35;
      p.pos.copy(origin).addScaledVector(unit, 0.5 + Math.random() * 1.4);
      const ang = Math.random() * Math.PI * 2;
      const spread = Math.tan(halfAngleRad * Math.random());
      const vDir = this.tmpVecD
        .copy(unit)
        .addScaledVector(perpA, Math.cos(ang) * spread)
        .addScaledVector(perpB, Math.sin(ang) * spread)
        .normalize();
      p.vel.copy(vDir).multiplyScalar(14 + Math.random() * 16);
      this.puffCol[i * 3] = 0.94;
      this.puffCol[i * 3 + 1] = 0.82;
      this.puffCol[i * 3 + 2] = 0.72;
      spawned++;
    }
    if (spawned > 0) (this.puffGeom.attributes.color as THREE.BufferAttribute).needsUpdate = true;
  }

  private spawnMaterialDust(
    pos: THREE.Vector3,
    normal: THREE.Vector3,
    radius: number,
    kind: PropMaterialKind,
    intensity: number
  ): void {
    const count = Math.min(48, Math.round((14 + radius * 3.5) * intensity));
    if (count <= 0) return;
    this.tmpCol.setHex(kind === 'metal' ? 0xffe19c : kind === 'wood' ? 0xb88f64 : 0xc9c0b2);

    let spawned = 0;
    for (let i = 0; i < MAX_PUFFS && spawned < count; i++) {
      const p = this.puffs[i];
      if (p.active) continue;
      p.active = true;
      p.age = 0;
      p.maxAge = 0.55 + Math.random() * 0.55;
      p.pos.set(
        pos.x + (Math.random() - 0.5) * 0.7,
        pos.y + Math.random() * 0.4,
        pos.z + (Math.random() - 0.5) * 0.7
      );
      const theta = Math.random() * Math.PI * 2;
      const spd = (3.5 + Math.random() * 6.5) * (0.65 + radius * 0.12);
      p.vel.set(
        Math.cos(theta) * spd + normal.x * 2.5,
        Math.random() * spd * 0.8 + Math.max(0.5, normal.y) * 2.8,
        Math.sin(theta) * spd + normal.z * 2.5
      );
      const isEmber = spawned % 3 === 0;
      const jitter = 0.85 + Math.random() * 0.25;
      if (isEmber) {
        this.puffCol[i * 3] = 1.0;
        this.puffCol[i * 3 + 1] = 0.56 + Math.random() * 0.34;
        this.puffCol[i * 3 + 2] = 0.14 + Math.random() * 0.18;
      } else {
        this.puffCol[i * 3] = Math.min(1, this.tmpCol.r * jitter);
        this.puffCol[i * 3 + 1] = Math.min(1, this.tmpCol.g * jitter);
        this.puffCol[i * 3 + 2] = Math.min(1, this.tmpCol.b * jitter);
      }
      spawned++;
    }
    if (spawned > 0) (this.puffGeom.attributes.color as THREE.BufferAttribute).needsUpdate = true;
  }

  public updateSpherePreview(
    visible: boolean,
    pos?: THREE.Vector3,
    normal?: THREE.Vector3,
    radius = 3.0,
    valid = true
  ): void {
    this.previewSphere.visible = visible && !!pos;
    this.previewRing.visible = visible && !!pos;
    this.previewCone.visible = false;
    if (!visible || !pos) return;
    const colorHex = valid ? 0xffbb86 : 0xf08578;
    this.previewSphere.position.copy(pos);
    this.previewSphere.scale.setScalar(radius);
    this.previewSphereMat.color.setHex(colorHex);

    this.previewRing.position.copy(pos).addScaledVector(normal ?? UP, 0.05);
    this.previewRing.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), (normal ?? UP).clone().normalize());
    this.previewRing.scale.setScalar(radius);
    this.previewRingMat.color.setHex(colorHex);
  }

  public updateConePreview(
    visible: boolean,
    origin?: THREE.Vector3,
    dir?: THREE.Vector3,
    length = 15,
    halfAngleRad = THREE.MathUtils.degToRad(35)
  ): void {
    this.previewCone.visible = visible && !!origin && !!dir;
    if (!visible || !origin || !dir) return;
    this.previewSphere.visible = false;
    this.previewRing.visible = false;
    const endR = Math.tan(halfAngleRad) * length;
    this.previewCone.position.copy(origin);
    this.previewCone.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir.clone().normalize());
    this.previewCone.scale.set(endR, endR, length);
  }

  public syncMarkers(
    markers: { pos: THREE.Vector3; normal: THREE.Vector3; countdownFrac: number | null }[],
    timeSec: number
  ): void {
    for (let i = 0; i < this.markerPool.length; i++) {
      const slot = this.markerPool[i];
      if (i >= markers.length) {
        slot.group.visible = false;
        continue;
      }
      const m = markers[i];
      slot.group.visible = true;
      slot.group.position.copy(m.pos).addScaledVector(m.normal, 0.14);
      slot.core.rotation.y = timeSec * 2.8 + i;
      slot.core.rotation.x = Math.sin(timeSec * 2.2 + i) * 0.25;
      slot.ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), m.normal.clone().normalize());
      if (m.countdownFrac !== null) {
        const pulse = 0.5 + 0.5 * Math.sin(timeSec * (10 + (1 - m.countdownFrac) * 18));
        slot.coreMat.color.setHex(pulse > 0.5 ? 0xffe4b8 : 0xff8a5c);
        slot.ringMat.color.setHex(0xff996b);
        slot.ring.scale.setScalar(0.85 + 0.3 * (1 - m.countdownFrac));
      } else {
        slot.coreMat.color.setHex(0xffbd87);
        slot.ringMat.color.setHex(0xffdfc2);
        slot.ring.scale.setScalar(1.0 + Math.sin(timeSec * 3.5 + i) * 0.08);
      }
    }
  }

  private updateWavePool(pool: ShockWave[], realDt: number, worldDt: number): void {
    for (const w of pool) {
      if (!w.active) continue;
      w.age += worldDt > 0 ? realDt : 0;
      if (w.age < 0) continue;
      if (w.age >= w.duration) {
        w.active = false;
        w.mesh.visible = false;
        continue;
      }
      w.mesh.visible = true;
      const t = w.age / w.duration;
      const ease = 1 - Math.pow(1 - t, 3);
      w.mesh.scale.setScalar(THREE.MathUtils.lerp(w.startScale, w.endScale, ease));
      w.mat.opacity = w.baseOpacity * (1 - t) * (1 - t);
    }
  }

  private updateFireballs(realDt: number, worldDt: number): void {
    for (const s of this.shells) {
      if (!s.active) continue;
      s.age += worldDt > 0 ? realDt : 0;
      if (s.age >= s.duration) {
        s.active = false;
        s.mesh.visible = false;
        continue;
      }
      s.mesh.visible = true;
      const t = s.age / s.duration;
      const ease = 1 - Math.pow(1 - t, 2.6);
      s.mesh.scale.setScalar(THREE.MathUtils.lerp(s.startScale, s.endScale, ease));
      s.mat.uniforms.uLife.value = Math.max(0, 1 - t);
      s.mat.uniforms.uOpacity.value = s.baseOpacity * (1 - t * t);
    }
  }

  public update(realDt: number, worldDt: number): void {
    for (const f of this.flashes) {
      if (!f.active) continue;
      f.age += realDt;
      if (f.age >= f.duration) {
        f.active = false;
        f.mesh.visible = false;
        continue;
      }
      const t = f.age / f.duration;
      f.mesh.scale.setScalar(THREE.MathUtils.lerp(f.peakScale * 0.5, f.peakScale, t));
      f.mat.opacity = (1 - t) * f.baseOpacity;
    }

    this.updateFireballs(realDt, worldDt);
    this.updateWavePool(this.rings, realDt, worldDt);

    if (this.lightAge > 0) {
      this.lightAge = Math.max(0, this.lightAge - realDt);
      const t = this.lightAge / Math.max(0.01, this.lightDur);
      this.light.intensity = this.lightPeak * t * t;
    } else {
      this.light.intensity = 0;
    }

    if (worldDt > 0) {
      let dirty = false;
      for (let i = 0; i < MAX_PUFFS; i++) {
        const p = this.puffs[i];
        if (!p.active) continue;
        p.age += worldDt;
        if (p.age >= p.maxAge) {
          p.active = false;
          this.puffPos[i * 3 + 1] = -999;
          dirty = true;
          continue;
        }
        dirty = true;
        p.vel.y += 1.6 * worldDt;
        p.vel.multiplyScalar(Math.exp(-3.2 * worldDt));
        p.pos.addScaledVector(p.vel, worldDt);
        this.puffPos[i * 3] = p.pos.x;
        this.puffPos[i * 3 + 1] = p.pos.y;
        this.puffPos[i * 3 + 2] = p.pos.z;
      }
      if (dirty) (this.puffGeom.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    }
  }

  public clear(): void {
    this.previewSphere.visible = false;
    this.previewRing.visible = false;
    this.previewCone.visible = false;
    this.lightAge = 0;
    this.light.intensity = 0;
    for (const f of this.flashes) {
      f.active = false;
      f.mesh.visible = false;
    }
    for (const w of this.shells) {
      w.active = false;
      w.mesh.visible = false;
    }
    for (const w of this.rings) {
      w.active = false;
      w.mesh.visible = false;
    }
    for (const s of this.markerPool) s.group.visible = false;
    for (let i = 0; i < MAX_PUFFS; i++) {
      this.puffs[i].active = false;
      this.puffPos[i * 3 + 1] = -999;
    }
    (this.puffGeom.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  }

  public dispose(): void {
    this.clear();
    this.sphereGeom.dispose();
    this.ringGeom.dispose();
    this.markerGeom.dispose();
    this.markerRingGeom.dispose();
    this.previewSphereMat.dispose();
    this.previewRingMat.dispose();
    this.previewCone.geometry.dispose();
    this.previewConeMat.dispose();
    for (const f of this.flashes) f.mat.dispose();
    for (const w of this.shells) w.mat.dispose();
    for (const w of this.rings) w.mat.dispose();
    for (const s of this.markerPool) {
      s.coreMat.dispose();
      s.ringMat.dispose();
    }
    this.puffGeom.dispose();
    (this.puffPoints.material as THREE.Material).dispose();
    this.scene.remove(this.group);
  }
}
