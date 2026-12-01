import * as THREE from 'three';
import { LimitlessController, SpatialEvent } from './limitless';
import { PlayerController } from './player';

const COLORS = {
  blue: new THREE.Color('#4aa3ff'),
  blueCore: new THREE.Color('#daf0ff'),
  red: new THREE.Color('#ff294c'),
  redCore: new THREE.Color('#fff0ee'),
  purple: new THREE.Color('#9c4dff'),
  purpleCore: new THREE.Color('#f7e8ff'),
  infinity: new THREE.Color('#b8e6ff'),
};
const UP = new THREE.Vector3(0, 1, 0);
const NORMAL = new THREE.Vector3(0, 0, 1);
const STREAK_COUNT = 54;
const SPARK_COUNT = 260;
const ARC_SEGMENTS = 18;
const MAX_RINGS = 64;
const MAX_INFINITY_LENSES = 14;

interface Ring {
  mesh: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  event?: SpatialEvent;
  age: number;
  life: number;
}

interface InfinityLens {
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  age: number;
  life: number;
  strength: number;
  baseScale: number;
}

interface SparkParticle {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  life: number;
  color: THREE.Color;
  mode: 'inward' | 'outward' | 'drift';
  target: THREE.Vector3;
}

const ORB_VERT = /* glsl */ `
  varying vec3 vSurface;
  varying float vFacing;
  varying float vViewDist;
  void main() {
    vec4 viewPos = modelViewMatrix * vec4(position, 1.0);
    vSurface = normalize(position);
    vFacing = dot(normalize(normalMatrix * normal), normalize(-viewPos.xyz));
    vViewDist = length(viewPos.xyz);
    gl_Position = projectionMatrix * viewPos;
  }
`;

// Layered 3D turbulent noise helper shared across Blue, Red, Purple shells
const NOISE_LIB = /* glsl */ `
  float wave3(vec3 p, float t, float freq) {
    float a = sin(p.x * freq + t) * cos(p.y * freq * 1.13 - t * 0.85) * sin(p.z * freq * 0.91 + t * 0.65);
    float b = cos((p.y + p.z) * freq * 1.7 - t * 1.4) * sin((p.x - p.z) * freq * 1.3 + t);
    return a * 0.62 + b * 0.38;
  }
`;

// Blue: Singularity core + abyssal void band + electric cobalt attraction turbulence
const BLUE_CORE_FRAG = /* glsl */ `
  uniform float time, opacity, detail, power;
  varying vec3 vSurface;
  varying float vFacing;
  ${NOISE_LIB}
  void main() {
    vec3 p = normalize(vSurface);
    float mu = abs(vFacing);
    float sing = pow(mu, 8.5);
    float horizon = smoothstep(0.16, 0.56, mu) * (1.0 - smoothstep(0.62, 0.94, mu));
    float rim = pow(1.0 - mu, 2.4);

    // Inward spiral striations tightening toward equatorial sink
    float theta = atan(p.z, p.x);
    float spiral = sin(theta * 5.0 + time * 7.5 + p.y * 9.0 + wave3(p, time * 2.2, 6.0) * 3.0);
    float vein = pow(max(0.0, spiral), 10.0) * detail;

    vec3 deepCobalt = vec3(0.04, 0.18, 0.62);
    vec3 electricBlue = vec3(0.26, 0.72, 1.45);
    vec3 whiteCore = vec3(1.25, 1.55, 1.85);
    vec3 darkAbyss = vec3(0.015, 0.04, 0.14);

    vec3 col = mix(deepCobalt, darkAbyss, horizon * 0.72);
    col = mix(col, electricBlue, clamp(rim * 0.9 + vein * 0.75, 0.0, 1.0));
    col = mix(col, whiteCore, clamp(sing * (1.0 + power * 0.35), 0.0, 1.0));

    float a = clamp(0.14 + sing * 0.95 + rim * 0.75 + vein * 0.45 + horizon * 0.3, 0.0, 0.98) * opacity;
    gl_FragColor = vec4(col, a);
  }
`;

// Blue Outer Vortex Shell: translucent inward-flowing turbulence + cobalt plasma arcs
const BLUE_SHELL_FRAG = /* glsl */ `
  uniform float time, opacity, detail, power;
  varying vec3 vSurface;
  varying float vFacing;
  ${NOISE_LIB}
  void main() {
    vec3 p = normalize(vSurface);
    float rim = pow(1.0 - abs(vFacing), 2.1);
    float n1 = wave3(p, -time * 3.8, 5.2);
    float n2 = wave3(p.yzx, -time * 5.1, 10.4);
    float stream = smoothstep(0.12, 0.78, n1 * 0.65 + n2 * 0.45 + 0.35);
    float filament = pow(max(0.0, 1.0 - abs(n1 - n2 * 0.5) * 3.2), 5.0) * detail;

    vec3 col = mix(vec3(0.10, 0.46, 1.15), vec3(0.75, 0.95, 1.55), clamp(filament * 0.8 + rim * 0.45, 0.0, 1.0));
    float a = clamp((rim * 0.55 + stream * 0.28 + filament * 0.48) * (0.65 + power * 0.35), 0.0, 0.86) * opacity;
    gl_FragColor = vec4(col, a);
  }
`;

// Red: Over-pressurized white-hot singularity + arterial crimson repulsion plasma + dark contrast veins
const RED_CORE_FRAG = /* glsl */ `
  uniform float time, opacity, detail, power;
  varying vec3 vSurface;
  varying float vFacing;
  ${NOISE_LIB}
  void main() {
    vec3 p = normalize(vSurface);
    float mu = abs(vFacing);
    float pulse = 0.88 + 0.12 * sin(time * 22.0);
    float core = pow(mu, 6.2) * pulse;
    float rim = pow(1.0 - mu, 2.6);

    float erupt = wave3(p, time * 5.2, 7.5);
    float ridge = pow(max(0.0, abs(erupt)), 2.2) * detail;
    float scorch = smoothstep(-0.25, -0.68, erupt);

    vec3 ruby = vec3(1.18, 0.07, 0.18);
    vec3 scarlet = vec3(1.65, 0.28, 0.24);
    vec3 whiteHot = vec3(1.85, 1.55, 1.48);
    vec3 obsidian = vec3(0.11, 0.015, 0.03);

    vec3 col = mix(ruby, obsidian, scorch * 0.62);
    col = mix(col, scarlet, clamp(rim * 0.95 + ridge * 0.6, 0.0, 1.0));
    col = mix(col, whiteHot, clamp(core * (1.05 + power * 0.35), 0.0, 1.0));

    float a = clamp(0.28 + core * 0.98 + rim * 0.84 + ridge * 0.42, 0.0, 0.99) * opacity;
    gl_FragColor = vec4(col, a);
  }
`;

// Red Outer Pressure Shell: outward-boiling compression sheath
const RED_SHELL_FRAG = /* glsl */ `
  uniform float time, opacity, detail, power;
  varying vec3 vSurface;
  varying float vFacing;
  ${NOISE_LIB}
  void main() {
    vec3 p = normalize(vSurface);
    float rim = pow(1.0 - abs(vFacing), 2.3);
    float boil = wave3(p, time * 6.5, 6.4);
    float flare = pow(max(0.0, boil), 2.5) * detail;
    float shockBand = smoothstep(0.18, 0.68, abs(sin(p.y * 10.0 - time * 11.0 + boil * 2.2)));

    vec3 col = mix(vec3(1.35, 0.12, 0.22), vec3(1.85, 0.72, 0.56), clamp(flare * 0.75 + rim * 0.5, 0.0, 1.0));
    float a = clamp((rim * 0.62 + flare * 0.45 + shockBand * 0.14) * (0.62 + power * 0.38), 0.0, 0.88) * opacity;
    gl_FragColor = vec4(col, a);
  }
`;

// Hollow Purple: White-violet void core + crimson/blue chaotic convergence scars + jagged annihilation arcs
const PURPLE_CORE_FRAG = /* glsl */ `
  uniform float time, opacity, detail, power;
  varying vec3 vSurface;
  varying float vFacing;
  ${NOISE_LIB}
  void main() {
    vec3 p = normalize(vSurface);
    float mu = abs(vFacing);
    float core = pow(mu, 5.2);
    float rim = pow(1.0 - mu, 2.0);
    float nA = wave3(p, time * 4.4, 6.8);
    float nB = wave3(p.zxy, -time * 5.6, 11.2);
    float voidBand = smoothstep(0.18, 0.58, mu) * (1.0 - smoothstep(0.52, 0.88, mu));

    // Chaotic blue & red duality scars rippling inside purple core
    float blueScar = pow(max(0.0, 1.0 - abs(nA + 0.22) * 5.2), 3.0) * detail;
    float redScar = pow(max(0.0, 1.0 - abs(nB - 0.24) * 5.2), 3.0) * detail;

    vec3 deepViolet = vec3(0.28, 0.04, 0.65);
    vec3 brightViolet = vec3(1.18, 0.36, 1.85);
    vec3 whiteCore = vec3(1.90, 1.68, 2.15);
    vec3 voidAbyss = vec3(0.04, 0.01, 0.09);

    vec3 col = mix(deepViolet, voidAbyss, voidBand * 0.74);
    col = mix(col, brightViolet, clamp(rim * 0.95 + abs(nA) * 0.4, 0.0, 1.0));
    col += vec3(0.22, 0.72, 1.6) * blueScar * 0.85;
    col += vec3(1.6, 0.16, 0.42) * redScar * 0.85;
    col = mix(col, whiteCore, clamp(core * 1.12, 0.0, 1.0));

    float a = clamp(0.32 + core * 0.98 + rim * 0.88 + (blueScar + redScar) * 0.45, 0.0, 1.0) * opacity;
    gl_FragColor = vec4(col, a);
  }
`;

// Hollow Purple Chaotic Outer Tempest
const PURPLE_SHELL_FRAG = /* glsl */ `
  uniform float time, opacity, detail, power;
  varying vec3 vSurface;
  varying float vFacing;
  ${NOISE_LIB}
  void main() {
    vec3 p = normalize(vSurface);
    float rim = pow(1.0 - abs(vFacing), 1.8);
    float n1 = wave3(p, time * 5.9, 7.2);
    float n2 = wave3(p.yxz, -time * 6.4, 13.5);
    float lightning = pow(max(0.0, 1.0 - abs(n1 - n2) * 4.8), 4.0) * detail;
    float plasma = smoothstep(0.05, 0.8, n1 * 0.55 + n2 * 0.45 + 0.28);

    vec3 tint = mix(vec3(0.75, 0.18, 1.48), vec3(1.55, 0.85, 2.05), clamp(lightning + rim * 0.5, 0.0, 1.0));
    tint += mix(vec3(0.12, 0.55, 1.3), vec3(1.3, 0.15, 0.35), step(0.0, n1 - n2)) * plasma * 0.28 * detail;

    float a = clamp((rim * 0.68 + lightning * 0.62 + plasma * 0.24) * (0.72 + power * 0.28), 0.0, 0.92) * opacity;
    gl_FragColor = vec4(tint, a);
  }
`;

// Infinity Passive Rim Shimmer (extremely subtle, NOT a solid sphere bubble)
const INFINITY_PASSIVE_FRAG = /* glsl */ `
  uniform float time, opacity, detail, power;
  varying vec3 vSurface;
  varying float vFacing;
  ${NOISE_LIB}
  void main() {
    vec3 p = normalize(vSurface);
    float mu = abs(vFacing);
    float edge = smoothstep(0.02, 0.22, 1.0 - mu) * pow(1.0 - mu, 4.2);
    float ripple = 0.5 + 0.5 * sin(p.y * 16.0 - time * 3.2 + wave3(p, time * 1.4, 4.5) * 4.0);
    vec3 col = mix(vec3(0.45, 0.82, 1.18), vec3(0.95, 0.98, 1.25), ripple * detail);
    float a = edge * (0.14 + 0.24 * power) * (0.65 + 0.35 * ripple) * opacity;
    if (a < 0.01) discard;
    gl_FragColor = vec4(col, a);
  }
`;

// Infinity Localized Contact Lens: spatial refraction ripples where incoming debris gets suspended
const INFINITY_LENS_FRAG = /* glsl */ `
  uniform float uAge, uStrength;
  varying vec2 vUv;
  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float r = length(p);
    if (r > 1.0) discard;
    float wavePhase = r * 18.0 - uAge * 14.0;
    float rings = (0.5 + 0.5 * cos(wavePhase)) * smoothstep(1.0, 0.1, r);
    float impactFlash = exp(-r * r * 6.5) * (1.0 - uAge);
    float edgeRing = exp(-pow((r - (0.35 + uAge * 0.55)) * 10.0, 2.0));
    vec3 col = mix(vec3(0.48, 0.85, 1.28), vec3(1.25, 1.42, 1.65), impactFlash + edgeRing * 0.5);
    float alpha = (rings * 0.42 + impactFlash * 0.72 + edgeRing * 0.55) * (1.0 - uAge) * clamp(0.45 + uStrength * 0.7, 0.0, 1.15);
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

function createShaderOrb(
  geometry: THREE.SphereGeometry,
  fragmentShader: string,
  doubleSided = false
): THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial> {
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: doubleSided ? THREE.DoubleSide : THREE.FrontSide,
    uniforms: {
      opacity: { value: 1 },
      time: { value: 0 },
      detail: { value: 1 },
      power: { value: 0.5 },
    },
    vertexShader: ORB_VERT,
    fragmentShader,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.visible = false;
  mesh.frustumCulled = false;
  return mesh;
}

export class LimitlessEffects {
  private readonly root = new THREE.Group();
  private readonly sphere = new THREE.SphereGeometry(1, 38, 24);
  private readonly ringGeometry = new THREE.RingGeometry(0.955, 1, 64);
  private readonly shockSphereGeom = new THREE.SphereGeometry(1, 24, 16);
  private readonly lensGeom = new THREE.PlaneGeometry(1, 1);

  private readonly rings: Ring[] = [];
  private readonly previewRings = Array.from({ length: 5 }, () => this.makeRing());
  private readonly fieldEdge = this.makeRing();

  // Blue layered 3D assembly
  private readonly blueCore = createShaderOrb(this.sphere, BLUE_CORE_FRAG);
  private readonly blueShell = createShaderOrb(this.sphere, BLUE_SHELL_FRAG, true);
  private readonly blueAura = createShaderOrb(this.sphere, INFINITY_PASSIVE_FRAG);

  // Red layered 3D assembly + charge/detonate shock shell
  private readonly redCore = createShaderOrb(this.sphere, RED_CORE_FRAG);
  private readonly redShell = createShaderOrb(this.sphere, RED_SHELL_FRAG, true);
  private readonly redShockSphere: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;
  private redShockAge = 1;

  // Hollow Purple layered 3D assembly + accretion corona ring
  private readonly purpleCore = createShaderOrb(this.sphere, PURPLE_CORE_FRAG);
  private readonly purpleShell = createShaderOrb(this.sphere, PURPLE_SHELL_FRAG, true);
  private readonly purpleCorona = this.makeRing();

  // Hand charging orbs (authentic Blue & Red pre-fusion cores)
  private readonly chargeBlue = createShaderOrb(this.sphere, BLUE_CORE_FRAG);
  private readonly chargeRed = createShaderOrb(this.sphere, RED_CORE_FRAG);
  private readonly chargeBlueShell = createShaderOrb(this.sphere, BLUE_SHELL_FRAG, true);
  private readonly chargeRedShell = createShaderOrb(this.sphere, RED_SHELL_FRAG, true);

  // Infinity restrained aura + localized interception contact lenses
  private readonly infinityAura = createShaderOrb(this.sphere, INFINITY_PASSIVE_FRAG);
  private readonly infinityLenses: InfinityLens[] = [];

  // Converging / crackling 3D geometry lines
  private readonly guidePoints = new Float32Array(6);
  private readonly guide = new THREE.Line(
    new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({
      transparent: true,
      depthWrite: false,
      opacity: 0.24,
      blending: THREE.AdditiveBlending,
    })
  );
  private readonly streakPoints = new Float32Array(STREAK_COUNT * 5 * 6);
  private readonly streaks = new THREE.LineSegments(
    new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({
      transparent: true,
      depthWrite: false,
      opacity: 0.42,
      blending: THREE.AdditiveBlending,
    })
  );
  private readonly arcPoints = new Float32Array(ARC_SEGMENTS * 6);
  private readonly arcLines = new THREE.LineSegments(
    new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({
      transparent: true,
      depthWrite: false,
      vertexColors: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
    })
  );
  private readonly arcColors = new Float32Array(ARC_SEGMENTS * 6);

  // Pooled 3D particle system for Blue inward debris, Red sparks, and Purple annihilation trails
  private readonly sparks: SparkParticle[] = Array.from({ length: SPARK_COUNT }, () => ({
    active: false,
    pos: new THREE.Vector3(),
    vel: new THREE.Vector3(),
    age: 0,
    life: 1,
    color: new THREE.Color(),
    mode: 'drift',
    target: new THREE.Vector3(),
  }));
  private readonly sparkPosBuf = new Float32Array(SPARK_COUNT * 3);
  private readonly sparkColBuf = new Float32Array(SPARK_COUNT * 3);
  private readonly sparkGeom = new THREE.BufferGeometry();
  private readonly sparkPoints: THREE.Points;

  private readonly light = new THREE.PointLight(0xb26bff, 0, 18, 1.7);
  private readonly tmpVec = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpFwd = new THREE.Vector3();
  private clock = 0;
  private hadRed = false;
  private lastRedPos = new THREE.Vector3();
  private lastRedRadius = 2;

  public onDistortionImpulse?: (pos: THREE.Vector3, dir: THREE.Vector3, strength: number) => void;

  constructor(scene: THREE.Scene) {
    this.guide.geometry.setAttribute('position', new THREE.BufferAttribute(this.guidePoints, 3).setUsage(THREE.DynamicDrawUsage));
    this.streaks.geometry.setAttribute('position', new THREE.BufferAttribute(this.streakPoints, 3).setUsage(THREE.DynamicDrawUsage));
    this.arcLines.geometry.setAttribute('position', new THREE.BufferAttribute(this.arcPoints, 3).setUsage(THREE.DynamicDrawUsage));
    this.arcLines.geometry.setAttribute('color', new THREE.BufferAttribute(this.arcColors, 3).setUsage(THREE.DynamicDrawUsage));
    this.streaks.frustumCulled = this.guide.frustumCulled = this.arcLines.frustumCulled = false;

    this.redShockSphere = new THREE.Mesh(
      this.shockSphereGeom,
      new THREE.MeshBasicMaterial({
        color: 0xff516d,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.BackSide,
      })
    );
    this.redShockSphere.visible = false;

    this.sparkGeom.setAttribute('position', new THREE.BufferAttribute(this.sparkPosBuf, 3).setUsage(THREE.DynamicDrawUsage));
    this.sparkGeom.setAttribute('color', new THREE.BufferAttribute(this.sparkColBuf, 3).setUsage(THREE.DynamicDrawUsage));
    this.sparkPoints = new THREE.Points(
      this.sparkGeom,
      new THREE.PointsMaterial({
        size: 0.16,
        vertexColors: true,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        sizeAttenuation: true,
      })
    );
    this.sparkPoints.frustumCulled = false;

    this.root.add(
      this.blueCore,
      this.blueShell,
      this.blueAura,
      this.redCore,
      this.redShell,
      this.redShockSphere,
      this.purpleCore,
      this.purpleShell,
      this.chargeBlue,
      this.chargeRed,
      this.chargeBlueShell,
      this.chargeRedShell,
      this.infinityAura,
      this.guide,
      this.streaks,
      this.arcLines,
      this.sparkPoints,
      this.light
    );

    for (let i = 0; i < MAX_RINGS; i++) this.rings.push({ mesh: this.makeRing(), age: 0, life: 0 });
    for (let i = 0; i < MAX_INFINITY_LENSES; i++) {
      const mat = new THREE.ShaderMaterial({
        uniforms: { uAge: { value: 0 }, uStrength: { value: 1 } },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
        `,
        fragmentShader: INFINITY_LENS_FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
      });
      const mesh = new THREE.Mesh(this.lensGeom, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      this.root.add(mesh);
      this.infinityLenses.push({ mesh, age: 1, life: 1, strength: 1, baseScale: 1 });
    }

    this.clear();
    scene.add(this.root);
  }

  private makeRing() {
    const ring = new THREE.Mesh(
      this.ringGeometry,
      new THREE.MeshBasicMaterial({
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -2,
      })
    );
    ring.visible = false;
    this.root.add(ring);
    return ring;
  }

  public clear(): void {
    this.root.visible = false;
    this.hadRed = false;
    this.redShockAge = 1;
    for (const slot of this.rings) {
      slot.event = undefined;
      slot.mesh.visible = false;
    }
    for (const lens of this.infinityLenses) {
      lens.age = 1;
      lens.mesh.visible = false;
    }
    for (const s of this.sparks) s.active = false;
  }

  private updateOrbMesh(
    mesh: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>,
    position: THREE.Vector3,
    radius: number,
    opacity: number,
    power: number,
    quiet: boolean
  ): void {
    mesh.visible = true;
    mesh.position.copy(position);
    mesh.scale.setScalar(radius);
    mesh.material.uniforms.time.value = quiet ? 0 : this.clock;
    mesh.material.uniforms.detail.value = quiet ? 0.38 : 1;
    mesh.material.uniforms.opacity.value = Math.min(1.15, opacity);
    mesh.material.uniforms.power.value = power;
  }

  private drawRing(
    mesh: Ring['mesh'],
    position: THREE.Vector3,
    direction: THREE.Vector3,
    radius: number,
    color: THREE.Color,
    opacity: number
  ): void {
    mesh.visible = true;
    mesh.position.copy(position);
    mesh.quaternion.setFromUnitVectors(NORMAL, direction);
    mesh.scale.setScalar(radius);
    mesh.material.color.copy(color);
    mesh.material.opacity = Math.min(0.88, Math.max(0, opacity));
  }

  private spawnSpark(
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    color: THREE.Color,
    life: number,
    mode: SparkParticle['mode'] = 'drift',
    target?: THREE.Vector3
  ): void {
    for (const s of this.sparks) {
      if (s.active) continue;
      s.active = true;
      s.pos.copy(pos);
      s.vel.copy(vel);
      s.age = 0;
      s.life = life;
      s.color.copy(color);
      s.mode = mode;
      if (target) s.target.copy(target);
      return;
    }
  }

  private emitSparkBurst(
    center: THREE.Vector3,
    count: number,
    speedMin: number,
    speedMax: number,
    colorA: THREE.Color,
    colorB: THREE.Color,
    lifeMin = 0.24,
    lifeMax = 0.62,
    forwardBias?: THREE.Vector3
  ): void {
    for (let i = 0; i < count; i++) {
      const dir = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
      if (forwardBias) dir.addScaledVector(forwardBias, 0.7).normalize();
      const spd = speedMin + Math.random() * (speedMax - speedMin);
      const col = Math.random() < 0.45 ? colorA : colorB;
      this.spawnSpark(
        center.clone().addScaledVector(dir, Math.random() * 0.25),
        dir.multiplyScalar(spd),
        col,
        lifeMin + Math.random() * (lifeMax - lifeMin)
      );
    }
  }

  private spawnInfinityLens(point: THREE.Vector3, normal: THREE.Vector3, strength: number): void {
    const slot = this.infinityLenses.find((l) => l.age >= 1) ?? this.infinityLenses[0];
    slot.age = 0;
    slot.life = 0.34;
    slot.strength = strength;
    slot.baseScale = 0.42 + strength * 0.52;
    slot.mesh.visible = true;
    slot.mesh.position.copy(point);
    slot.mesh.quaternion.setFromUnitVectors(NORMAL, normal.clone().normalize());
  }

  private eventRing(entry: SpatialEvent, low: boolean): void {
    if (entry.style === 'wake' && low) return;
    if (entry.technique === 'infinity' && entry.style === 'ripple') {
      this.spawnInfinityLens(entry.position, entry.direction, entry.radius);
      this.emitSparkBurst(entry.position, low ? 3 : 6, 0.6, 2.2, COLORS.infinity, COLORS.blueCore, 0.16, 0.32, entry.direction);
      return;
    }
    const free = this.rings.find((slot) => !slot.event);
    if (!free) return;
    free.event = entry;
    free.age = 0;
    free.life = entry.style === 'wake' ? 0.38 : entry.style === 'rim' ? 0.52 : entry.style === 'ripple' ? 0.28 : 0.46;
  }

  private writeArcSegment(
    idx: number,
    a: THREE.Vector3,
    b: THREE.Vector3,
    jitter: number,
    colA: THREE.Color,
    colB: THREE.Color
  ): void {
    if (idx >= ARC_SEGMENTS) return;
    const mid = this.tmpVec.lerpVectors(a, b, 0.5);
    mid.x += (Math.random() - 0.5) * jitter;
    mid.y += (Math.random() - 0.5) * jitter;
    mid.z += (Math.random() - 0.5) * jitter;
    const pOff = idx * 6;
    this.arcPoints[pOff] = a.x;
    this.arcPoints[pOff + 1] = a.y;
    this.arcPoints[pOff + 2] = a.z;
    this.arcPoints[pOff + 3] = mid.x;
    this.arcPoints[pOff + 4] = mid.y;
    this.arcPoints[pOff + 5] = mid.z;
    this.arcColors[pOff] = colA.r;
    this.arcColors[pOff + 1] = colA.g;
    this.arcColors[pOff + 2] = colA.b;
    this.arcColors[pOff + 3] = colB.r;
    this.arcColors[pOff + 4] = colB.g;
    this.arcColors[pOff + 5] = colB.b;
  }

  private streakField(center: THREE.Vector3, radius: number, elapsed: number, intensity: number, low: boolean): void {
    const count = low ? 16 : STREAK_COUNT;
    const angleStep = Math.PI * (3 - Math.sqrt(5));
    let offset = 0;
    for (let i = 0; i < count; i++) {
      const cycle = (elapsed * (0.85 + (i % 5) * 0.06) + i * 0.381966) % 1;
      const latitude = 0.24 + (i % 9) * 0.08;
      for (let j = 0; j < 5; j++) {
        for (let k = 0; k < 2; k++) {
          const travel = Math.max(0.03, Math.pow(1 - cycle, 1.35) - (j + k) * 0.042);
          const arc = i * angleStep + (1 - travel) * (i % 2 === 0 ? 1.85 : -1.85);
          const r = radius * travel * 0.94;
          this.streakPoints[offset++] = center.x + Math.cos(arc) * r;
          this.streakPoints[offset++] = center.y + Math.sin(arc * 0.65 + i) * r * latitude;
          this.streakPoints[offset++] = center.z + Math.sin(arc) * r;
        }
      }
    }
    this.streaks.geometry.setDrawRange(0, offset / 3);
    this.streaks.geometry.attributes.position.needsUpdate = true;
    this.streaks.material.color.copy(COLORS.blue);
    this.streaks.material.opacity = intensity * 0.44;
    this.streaks.visible = true;
  }

  private stepSparks(dt: number): void {
    let activeCount = 0;
    for (let i = 0; i < this.sparks.length; i++) {
      const s = this.sparks[i];
      if (!s.active) continue;
      s.age += dt;
      const t = s.age / s.life;
      if (t >= 1) {
        s.active = false;
        continue;
      }
      if (s.mode === 'inward') {
        const pull = this.tmpVec.subVectors(s.target, s.pos);
        const dist = pull.length();
        if (dist < 0.22) {
          s.active = false;
          continue;
        }
        pull.divideScalar(dist);
        s.vel.addScaledVector(pull, dt * 26);
        s.vel.multiplyScalar(1 - dt * 1.4);
      } else {
        s.vel.multiplyScalar(Math.max(0, 1 - dt * 2.2));
      }
      s.pos.addScaledVector(s.vel, dt);

      const p3 = activeCount * 3;
      this.sparkPosBuf[p3] = s.pos.x;
      this.sparkPosBuf[p3 + 1] = s.pos.y;
      this.sparkPosBuf[p3 + 2] = s.pos.z;
      const fade = Math.sin(t * Math.PI);
      this.sparkColBuf[p3] = s.color.r * fade;
      this.sparkColBuf[p3 + 1] = s.color.g * fade;
      this.sparkColBuf[p3 + 2] = s.color.b * fade;
      activeCount++;
    }
    this.sparkGeom.setDrawRange(0, activeCount);
    if (activeCount > 0) {
      this.sparkGeom.attributes.position.needsUpdate = true;
      this.sparkGeom.attributes.color.needsUpdate = true;
    }
    this.sparkPoints.visible = activeCount > 0;
  }

  public update(
    dt: number,
    state: LimitlessController,
    player: PlayerController,
    intensity: number,
    low: boolean,
    quiet: boolean,
    outline: boolean
  ): void {
    this.clock += dt;
    this.root.visible = true;
    this.blueCore.visible = this.blueShell.visible = this.blueAura.visible = false;
    this.redCore.visible = this.redShell.visible = false;
    this.purpleCore.visible = this.purpleShell.visible = this.purpleCorona.visible = false;
    this.chargeBlue.visible = this.chargeRed.visible = this.infinityAura.visible = false;
    this.chargeBlueShell.visible = this.chargeRedShell.visible = false;
    this.streaks.visible = this.guide.visible = this.fieldEdge.visible = this.arcLines.visible = false;
    this.light.intensity = 0;
    for (const mesh of this.previewRings) mesh.visible = false;

    const level = intensity * (quiet ? 0.52 : 1);
    const eye = player.getEyePosition();
    let arcIdx = 0;

    // 1. Process new physics events (Red burst, Purple carves & wake, Infinity interceptions)
    for (const event of state.events) {
      this.eventRing(event, low || quiet);
      if (!quiet) {
        if (event.technique === 'red' && event.style === 'pulse') {
          this.redShockAge = 0;
          this.redShockSphere.position.copy(event.position);
          this.lastRedRadius = Math.max(2.5, event.radius);
          this.emitSparkBurst(event.position, low ? 14 : 36, 9, 26, COLORS.redCore, COLORS.red, 0.25, 0.56);
          this.onDistortionImpulse?.(event.position, event.direction, 1.35);
        } else if (event.technique === 'purple' && event.style === 'rim') {
          this.emitSparkBurst(event.position, low ? 8 : 22, 5, 18, COLORS.purpleCore, COLORS.purple, 0.28, 0.65);
          this.onDistortionImpulse?.(event.position, event.direction, 1.1);
        } else if (event.technique === 'purple' && event.style === 'wake' && event.end) {
          const jitter = event.radius * 0.72;
          for (let i = 0; i < (low ? 2 : 5); i++) {
            const p = new THREE.Vector3().lerpVectors(event.position, event.end, Math.random());
            p.x += (Math.random() - 0.5) * jitter;
            p.y += (Math.random() - 0.5) * jitter;
            p.z += (Math.random() - 0.5) * jitter;
            const drift = event.direction.clone().multiplyScalar(-1.5 - Math.random() * 2.5);
            this.spawnSpark(p, drift, Math.random() < 0.4 ? COLORS.purpleCore : COLORS.purple, 0.35 + Math.random() * 0.45);
          }
        }
      }
    }
    state.events.length = 0;

    // 2. Update expanding shock rings & localized Infinity interception lenses
    for (const slot of this.rings) {
      const event = slot.event;
      if (!event) continue;
      slot.age += dt;
      const t = slot.age / slot.life;
      if (t >= 1) {
        slot.event = undefined;
        slot.mesh.visible = false;
        continue;
      }
      const expanding = 0.24 + 0.78 * Math.sqrt(t);
      const position = event.end ? event.position.clone().lerp(event.end, 0.5) : event.position;
      const range =
        event.style === 'wake'
          ? 0.72 + t * 0.22
          : event.style === 'rim'
            ? 0.96 + t * 0.32
            : event.technique === 'blue' && event.style === 'pulse'
              ? 1 - t * 0.85
              : expanding;
      const alpha = event.style === 'wake' ? 0.24 : event.style === 'rim' ? 0.58 : 0.74;
      this.drawRing(slot.mesh, position, event.direction, event.radius * range, COLORS[event.technique], (1 - t) * alpha * level);
    }

    for (const lens of this.infinityLenses) {
      if (lens.age >= 1) continue;
      lens.age = Math.min(1, lens.age + dt / lens.life);
      if (lens.age >= 1) {
        lens.mesh.visible = false;
        continue;
      }
      const s = lens.baseScale * (0.7 + 0.65 * Math.sqrt(lens.age));
      lens.mesh.scale.setScalar(s);
      lens.mesh.material.uniforms.uAge.value = lens.age;
      lens.mesh.material.uniforms.uStrength.value = lens.strength * level;
    }

    // Red detonation shockwave sphere
    if (this.redShockAge < 1) {
      this.redShockAge = Math.min(1, this.redShockAge + dt * 3.4);
      const t = this.redShockAge;
      this.redShockSphere.visible = t < 1;
      this.redShockSphere.scale.setScalar(0.35 + Math.pow(t, 0.58) * this.lastRedRadius * 0.92);
      this.redShockSphere.material.opacity = (1 - t) * (1 - t) * 0.42 * level;
    } else {
      this.redShockSphere.visible = false;
    }

    // 3. Active Cursed Technique Lapse: Blue
    if (state.blue) {
      const { position, orbRadius, charge } = state.blue;
      const power = 0.4 + charge;
      this.updateOrbMesh(this.blueCore, position, orbRadius, level, power, quiet);
      this.updateOrbMesh(this.blueShell, position, orbRadius * 1.48, level * 0.92, power, quiet);
      this.updateOrbMesh(this.blueAura, position, orbRadius * 2.15, level * 0.72, power, quiet);
    } else if (state.field) {
      const { center, radius, remaining, strength } = state.field;
      const life = Math.min(1, remaining * 4);
      const power = THREE.MathUtils.clamp((strength - 25) / 80, 0.15, 1.4);
      const coreR = Math.min(0.62, radius * 0.125) * (0.94 + 0.06 * Math.sin(this.clock * 14));
      this.updateOrbMesh(this.blueCore, center, coreR, level * life, power, quiet);
      this.updateOrbMesh(this.blueShell, center, coreR * 1.48, level * life * 0.92, power, quiet);
      this.updateOrbMesh(this.blueAura, center, coreR * 2.15, level * life * 0.72, power, quiet);
      this.drawRing(this.fieldEdge, center, UP, radius, COLORS.blue, 0.24 * level * life);
      if (!quiet) {
        this.streakField(center, radius, this.clock, level * life, low);
        // Spawn continuous inward-sucked debris sparks from field perimeter
        if (Math.random() < (low ? 0.45 : 0.95)) {
          const dir = new THREE.Vector3(Math.random() - 0.5, (Math.random() - 0.5) * 0.55, Math.random() - 0.5).normalize();
          const spawnPos = center.clone().addScaledVector(dir, radius * (0.45 + Math.random() * 0.45));
          const tangent = new THREE.Vector3(-dir.z, 0.12, dir.x).normalize();
          this.spawnSpark(
            spawnPos,
            tangent.multiplyScalar(3.5 + power * 3.5),
            Math.random() < 0.5 ? COLORS.blueCore : COLORS.blue,
            0.55,
            'inward',
            center
          );
        }
        // Crackling inward cobalt electrical arcs around Blue singularity
        for (let a = 0; a < (low ? 1 : 4); a++) {
          const ang = this.clock * (5 + a) + a * 1.6;
          const pOuter = center.clone().add(new THREE.Vector3(Math.cos(ang) * coreR * 2.3, Math.sin(ang * 1.3) * coreR * 1.5, Math.sin(ang) * coreR * 2.3));
          this.writeArcSegment(arcIdx++, pOuter, center, coreR * 0.75, COLORS.blue, COLORS.blueCore);
        }
        if (!low) {
          this.light.color.copy(COLORS.blue);
          this.light.position.copy(center);
          this.light.intensity = (6 + power * 6) * level * life;
        }
      }
    }

    // 4. Active Cursed Technique Reversal: Red projectile
    if (state.red) {
      const rPos = state.red.position;
      const c = state.red.charge;
      const coreR = state.red.orbRadius;
      this.updateOrbMesh(this.redCore, rPos, coreR, level, 0.4 + c, quiet);
      this.updateOrbMesh(this.redShell, rPos, coreR * 1.44, level * 0.95, 0.4 + c, quiet);
      if (!quiet) {
        for (let a = 0; a < (low ? 2 : 5); a++) {
          const dir = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
          const tip = rPos.clone().addScaledVector(dir, coreR * (2.2 + c * 1.8));
          this.writeArcSegment(arcIdx++, rPos, tip, coreR * 0.65, COLORS.redCore, COLORS.red);
        }
        if (Math.random() < 0.9) {
          const backVel = state.red.direction.clone().multiplyScalar(-6 - c * 8);
          backVel.x += (Math.random() - 0.5) * 4;
          backVel.y += (Math.random() - 0.5) * 4;
          backVel.z += (Math.random() - 0.5) * 4;
          this.spawnSpark(rPos.clone(), backVel, Math.random() < 0.4 ? COLORS.redCore : COLORS.red, 0.28);
        }
        if (!low) {
          this.light.color.copy(COLORS.red);
          this.light.position.copy(rPos);
          this.light.intensity = (10 + c * 8) * level;
        }
      }
      this.hadRed = true;
      this.lastRedPos.copy(rPos);
    } else if (this.hadRed) {
      this.hadRed = false;
    }

    // 5. Active Hollow Purple Sphere
    if (state.purple) {
      const { position, charge } = state.purple;
      const radius = state.purpleBoreRadius(state.purple);
      this.updateOrbMesh(this.purpleCore, position, radius * 0.92, level, 0.7 + charge * 0.7, quiet);
      this.updateOrbMesh(this.purpleShell, position, radius * 1.32, level * 0.96, 0.7 + charge * 0.7, quiet);
      if (!quiet) {
        const tiltDir = this.tmpFwd.set(Math.sin(this.clock * 4.5), 0.38, Math.cos(this.clock * 4.5)).normalize();
        this.drawRing(this.purpleCorona, position, tiltDir, radius * 1.52, COLORS.purpleCore, 0.48 * level);
        for (let a = 0; a < (low ? 2 : 6); a++) {
          const d = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
          const tip = position.clone().addScaledVector(d, radius * (1.85 + Math.random() * 0.95));
          const remnant = a === 0 ? COLORS.blueCore : a === 1 ? COLORS.red : COLORS.purpleCore;
          this.writeArcSegment(arcIdx++, position, tip, radius * 0.58, remnant, COLORS.purple);
        }
        if (!low) {
          this.light.color.copy(COLORS.purple);
          this.light.position.copy(position);
          this.light.intensity = (18 + charge * 10) * level * THREE.MathUtils.smoothstep(position.distanceTo(eye), 0.5, 4.5);
        }
      }
    }

    // 6. Passive Infinity Shimmer (subtle near torso; strengthens only when actively resisting threats)
    if (state.infinity) {
      const bodyCenter = player.getCenterPos();
      const pulse = 0.5 + 0.5 * Math.sin(this.clock * 3.4);
      const resistBoost = this.infinityLenses.some((l) => l.age < 1) ? 0.65 : 0.14;
      if (outline || resistBoost > 0.2) {
        this.updateOrbMesh(
          this.infinityAura,
          bodyCenter,
          0.95 + pulse * 0.05,
          level * (outline ? 0.92 : 0.55),
          resistBoost,
          quiet
        );
      }
    }

    // 7. Aiming Preview & Convergence Hand Preparation
    const aim = state.preview;
    const cast = state.aiming;
    if (aim && cast) {
      const charge = state.charge();
      const { radius, range } = state.previewSize(cast.technique, charge);
      const color = aim.valid ? COLORS[cast.technique] : new THREE.Color('#ffd18e');

      if (cast.technique === 'blue') {
        this.drawRing(this.previewRings[0], aim.target, UP, radius, color, level * 0.36);
        this.drawRing(this.previewRings[1], aim.target, aim.direction, 0.36 + charge * 0.35, color, level * 0.58);
      } else if (cast.technique === 'red' && cast.alternate) {
        this.drawRing(this.previewRings[0], aim.origin.clone().addScaledVector(UP, -0.55), UP, radius, color, 0.38 * level);
      } else {
        const length = Math.min(range, aim.target.distanceTo(aim.origin));
        const end = aim.origin.clone().addScaledVector(aim.direction, length);
        const start = aim.origin.clone().addScaledVector(aim.direction, Math.min(2.4, length * 0.4));
        start.toArray(this.guidePoints, 0);
        end.toArray(this.guidePoints, 3);
        this.guide.geometry.attributes.position.needsUpdate = true;
        this.guide.material.color.copy(color);
        this.guide.material.opacity = 0.28 * level;
        this.guide.visible = true;
        const rings = cast.technique === 'purple' && !low ? 4 : 1;
        for (let i = 0; i < rings; i++) {
          const position = aim.origin.clone().addScaledVector(aim.direction, length * (1 - i / (rings + 1)));
          this.drawRing(this.previewRings[i], position, aim.direction, radius, color, (0.3 * level) / (1 + i * 0.32));
        }
      }

      if (aim.valid) {
        const hands = aim.origin;
        this.tmpRight.crossVectors(aim.direction, UP).normalize();
        const orbSize = aim.orbRadius;
        if (cast.technique === 'purple') {
          const converge = 1 - THREE.MathUtils.smoothstep(charge, 0.08, 0.86);
          this.updateOrbMesh(this.purpleCore, hands, orbSize, level * (1 - converge * .38), 0.55 + charge * .65, quiet);
          this.updateOrbMesh(this.purpleShell, hands, orbSize * 1.24, level * .85, 0.55 + charge * .65, quiet);
          if (converge > .01 && !quiet) {
            const handDist = orbSize * (0.65 + converge * 1.25);
            const leftPos = hands.clone().addScaledVector(this.tmpRight, -handDist);
            const rightPos = hands.clone().addScaledVector(this.tmpRight, handDist);
            this.updateOrbMesh(this.chargeBlue, leftPos, orbSize * .55, level * converge, charge, quiet);
            this.updateOrbMesh(this.chargeRed, rightPos, orbSize * .55, level * converge, charge, quiet);
            this.writeArcSegment(arcIdx++, leftPos, hands, orbSize * .65, COLORS.blueCore, COLORS.purpleCore);
            this.writeArcSegment(arcIdx++, rightPos, hands, orbSize * .65, COLORS.redCore, COLORS.purpleCore);
          }
        } else if (cast.technique === 'blue') {
          this.updateOrbMesh(this.chargeBlue, hands, orbSize, level, charge, quiet);
          this.updateOrbMesh(this.chargeBlueShell, hands, orbSize * 1.34, level, charge, quiet);
        } else {
          this.updateOrbMesh(this.chargeRed, hands, orbSize, level, charge, quiet);
          this.updateOrbMesh(this.chargeRedShell, hands, orbSize * 1.34, level, charge, quiet);
        }
        if (!quiet && !low) {
          this.light.color.copy(COLORS[cast.technique]);
          this.light.position.copy(hands);
          this.light.intensity = (2 + charge * 7) * level;
        }
      }
    }

    if (arcIdx > 0) {
      this.arcLines.geometry.setDrawRange(0, arcIdx * 2);
      this.arcLines.geometry.attributes.position.needsUpdate = true;
      this.arcLines.geometry.attributes.color.needsUpdate = true;
      this.arcLines.visible = true;
    }

    this.stepSparks(dt);
  }
}
