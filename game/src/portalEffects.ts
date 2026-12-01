import * as THREE from 'three';
import { cloneCharacterModel, LoadedCharacterAssets } from './assetLoader';
import { SorcererCharacter } from './character';
import { PortalsSettings, QualityPreset } from './config';
import { SliceableEntity } from './physics';
import {
  computeObliqueProjectionMatrix,
  computePortalTransferMatrix,
  computePortalTransferQuaternion,
  mapCameraMatrixThroughPortal,
  PortalFrame,
} from './portalMath';

const PORTAL_VIEW_VERT = /* glsl */ `
  varying vec4 vClipPos;
  varying vec2 vLocal;
  void main() {
    vLocal = position.xy;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vClipPos = projectionMatrix * viewMatrix * wp;
    gl_Position = vClipPos;
  }
`;

const PORTAL_VIEW_FRAG = /* glsl */ `
  uniform sampler2D uViewTex;
  uniform float uLinked;
  uniform float uTime;
  uniform vec3 uTintA;
  uniform vec3 uTintB;
  uniform float uOpen;
  varying vec4 vClipPos;
  varying vec2 vLocal;

  void main() {
    float r = length(vLocal);
    if (r > 1.0) discard;
    float edgeMask = 1.0 - smoothstep(0.94, 1.0, r);

    if (uLinked > 0.5 && vClipPos.w > 0.001) {
      vec2 screenUv = (vClipPos.xy / vClipPos.w) * 0.5 + 0.5;
      float ang = atan(vLocal.y, vLocal.x);
      // Subtle spatial refraction confined strictly to the outer 15% rim so the interior remains razor sharp
      float rimZone = smoothstep(0.84, 0.99, r);
      vec2 swirlDir = vec2(-vLocal.y, vLocal.x) / max(0.001, r);
      float irisWave = (1.0 - smoothstep(0.75, 1.0, uOpen)) * sin(r * 22.0 - uTime * 16.0) * 0.012;
      float ripple = sin(ang * 9.0 - uTime * 5.6 + r * 16.0) * 0.0055 * rimZone + irisWave;
      screenUv = clamp(screenUv + swirlDir * ripple, vec2(0.002), vec2(0.998));
      vec3 sceneCol = texture2D(uViewTex, screenUv).rgb;
      float innerDepth = smoothstep(0.76, 0.985, r);
      float filament = 0.5 + 0.5 * sin(ang * 10.0 - uTime * 4.4 + r * 18.0);
      float rimGlow = innerDepth * (0.28 + 0.22 * filament);
      vec3 col = mix(sceneCol, mix(uTintA, uTintB, 0.35) * 1.25, rimGlow);
      gl_FragColor = vec4(col, edgeMask * uOpen);
      return;
    }

    // Unlinked spatial shimmer fallback
    float ang = atan(vLocal.y, vLocal.x);
    float swirl = 0.5 + 0.5 * sin(ang * 5.0 - uTime * 3.4 + r * 9.0);
    float rings = 0.5 + 0.5 * cos(r * 18.0 - uTime * 4.2);
    vec3 col = mix(uTintB * 0.22, uTintA * 0.9, swirl * 0.55 + rings * 0.25 + smoothstep(0.7, 0.98, r) * 0.45);
    float alpha = (0.36 + 0.44 * smoothstep(0.4, 0.96, r) + 0.14 * swirl) * edgeMask * uOpen;
    gl_FragColor = vec4(col, alpha);
  }
`;

const PORTAL_RIM_VERT = /* glsl */ `
  varying vec2 vP;
  void main() {
    vP = uv * 2.0 - 1.0;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const PORTAL_RIM_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uOpen;
  uniform float uLinked;
  uniform float uBlocked;
  uniform float uIntensity;
  uniform float uHarmonic;
  uniform vec3 uColorMain;
  uniform vec3 uColorHot;
  varying vec2 vP;

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  void main() {
    float r = length(vP);
    if (r > 1.0 || r < 0.68) discard;

    float ang = atan(vP.y, vP.x);
    float ringPos = 0.855;
    float coreBand = exp(-pow((r - ringPos) * 46.0, 2.0));
    float midBand = exp(-pow((r - 0.835) * 26.0, 2.0));
    float outerHalo = exp(-pow((r - ringPos) * 10.5, 2.0));

    // Layered counter-rotating plasma filaments & high-frequency corona crackles
    float filamentA = sin(ang * uHarmonic + uTime * 5.8 + r * 26.0) * 0.5 + 0.5;
    float filamentB = sin(ang * (uHarmonic - 4.0) - uTime * 4.1 - r * 18.0) * 0.5 + 0.5;
    float wavePulse = 0.80 + 0.20 * sin(uTime * 6.4 - ang * 3.0);
    float arcNoise = hash12(vec2(floor(ang * 32.0 + uTime * 11.0), floor(r * 24.0)));
    float sparks = smoothstep(0.60, 0.99, arcNoise) * exp(-pow((r - 0.895) * 15.0, 2.0));

    vec3 mainCol = uBlocked > 0.5 ? vec3(0.95, 0.36, 0.32) : uColorMain;
    vec3 hotCol = uBlocked > 0.5 ? vec3(1.0, 0.76, 0.7) : uColorHot;

    float braid = coreBand * (0.82 + 0.54 * filamentA) * wavePulse
      + midBand * (0.38 + 0.38 * filamentB)
      + outerHalo * (0.30 + 0.36 * filamentB)
      + sparks * 1.05;
    vec3 col = mix(mainCol, hotCol, clamp(coreBand * 0.92 + sparks * 0.82, 0.0, 1.0));
    float alpha = clamp(braid * (0.72 + 0.32 * uLinked) * uIntensity, 0.0, 1.0) * uOpen;
    if (alpha < 0.01) discard;
    // Controlled HDR peak above 0.94 bloom threshold for luminous spatial ring
    gl_FragColor = vec4(col * (1.42 + 0.45 * coreBand + sparks * 0.35), alpha);
  }
`;

const PREVIEW_RING_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uValid;
  uniform float uOpacity;
  varying vec2 vP;

  void main() {
    float r = length(vP);
    if (r > 1.0 || r < 0.70) discard;
    float ang = atan(vP.y, vP.x);
    float dash = uValid > 0.5 ? (0.75 + 0.25 * sin(ang * 10.0 + uTime * 4.0)) : smoothstep(0.1, 0.4, abs(sin(ang * 6.0)));
    float band = exp(-pow((r - 0.86) * 32.0, 2.0)) * dash;
    float inner = exp(-pow((r - 0.81) * 44.0, 2.0)) * 0.45;
    vec3 col = uValid > 0.5 ? vec3(0.58, 0.90, 0.96) : vec3(0.96, 0.42, 0.36);
    float alpha = (band + inner) * uOpacity;
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

interface PortalVisualSlot {
  root: THREE.Group;
  screen: THREE.Mesh<THREE.CircleGeometry, THREE.ShaderMaterial>;
  back: THREE.Mesh<THREE.CircleGeometry, THREE.ShaderMaterial>;
  rim: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  rimDepth: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  light: THREE.PointLight;
  badge: THREE.Sprite;
  openProgress: number;
  rtPing: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  activeReadIdx: number;
  resolution: number;
}

interface ClosingRingAnim {
  active: boolean;
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  age: number;
  duration: number;
  rx: number;
  ry: number;
}

interface ClippedEntityRecord {
  entity: SliceableEntity;
  originalMaterials: Map<THREE.Mesh, THREE.Material | THREE.Material[]>;
  clippedOriginalMaterials: THREE.Material[];
  proxyGroup: THREE.Group;
  proxyMaterials: THREE.Material[];
}

export class PortalEffects {
  private readonly scene: THREE.Scene;
  private readonly slotA: PortalVisualSlot;
  private readonly slotB: PortalVisualSlot;
  private readonly virtualCamera = new THREE.PerspectiveCamera();

  private readonly previewRoot = new THREE.Group();
  private readonly previewRing: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly previewArrow: THREE.Group;

  private readonly sparksCount = 180;
  private readonly sparkPos = new Float32Array(this.sparksCount * 3);
  private readonly sparkCol = new Float32Array(this.sparksCount * 3);
  private readonly sparkVel = new Float32Array(this.sparksCount * 3);
  private readonly sparkAge = new Float32Array(this.sparksCount);
  private readonly sparkLife = new Float32Array(this.sparksCount);
  private readonly sparkGeom = new THREE.BufferGeometry();
  private readonly sparkPoints: THREE.Points;
  private nextSpark = 0;
  private readonly closingRings: ClosingRingAnim[] = [];
  private readonly tmpSparkCol = new THREE.Color();
  private readonly tmpSparkPt = new THREE.Vector3();
  private readonly tmpSparkTan = new THREE.Vector3();

  private readonly activeEntityClips = new Map<number, ClippedEntityRecord>();
  private playerProxy: { root: THREE.Group; pivot: THREE.Group; model: THREE.Group; mats: THREE.Material[] } | null = null;
  private playerOriginalClips: Map<THREE.Mesh, THREE.Material | THREE.Material[]> | null = null;
  private playerClonedMats: THREE.Material[] = [];
  private currentAssets: LoadedCharacterAssets | null = null;

  private elapsed = 0;
  private readonly tmpMat4 = new THREE.Matrix4();
  private readonly tmpVec = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpScale = new THREE.Vector3();
  private readonly frustum = new THREE.Frustum();
  private readonly projScreen = new THREE.Matrix4();
  private readonly entranceClipPlane = new THREE.Plane();
  private readonly exitClipPlane = new THREE.Plane();

  constructor(scene: THREE.Scene, initialAssets: LoadedCharacterAssets) {
    this.scene = scene;
    this.currentAssets = initialAssets;

    this.slotA = this.createSlot('A', 0xf4a644, 0xffe49e, 0x724014);
    this.slotB = this.createSlot('B', 0x52c7eb, 0xbef5ff, 0x1b3768);
    scene.add(this.slotA.root, this.slotB.root);

    // Preview rig
    const prevMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: { value: 0 },
        uValid: { value: 1 },
        uOpacity: { value: 0.85 },
      },
      vertexShader: PORTAL_RIM_VERT,
      fragmentShader: PREVIEW_RING_FRAG,
    });
    this.previewRing = new THREE.Mesh(new THREE.PlaneGeometry(2.3, 2.3), prevMat);
    this.previewRing.renderOrder = 5;
    this.previewRoot.add(this.previewRing);

    this.previewArrow = new THREE.Group();
    const shaft = new THREE.Mesh(
      new THREE.CylinderGeometry(0.032, 0.032, 0.72, 10),
      new THREE.MeshBasicMaterial({ color: 0x91e4f2, transparent: true, opacity: 0.88 })
    );
    shaft.rotation.x = Math.PI * 0.5;
    shaft.position.z = 0.36;
    const tip = new THREE.Mesh(
      new THREE.ConeGeometry(0.11, 0.24, 12),
      new THREE.MeshBasicMaterial({ color: 0xf7e3a4, transparent: true, opacity: 0.94 })
    );
    tip.rotation.x = Math.PI * 0.5;
    tip.position.z = 0.78;
    this.previewArrow.add(shaft, tip);
    this.previewRoot.add(this.previewArrow);
    this.previewRoot.visible = false;
    for (const cRing of this.closingRings) {
      cRing.active = false;
      cRing.mesh.visible = false;
    }
    this.slotA.light.visible = false;
    this.slotB.light.visible = false;
    scene.add(this.previewRoot);

    // Sparks buffer
    for (let i = 0; i < this.sparksCount; i++) {
      this.sparkAge[i] = 10;
      this.sparkLife[i] = 1;
      this.sparkPos[i * 3 + 1] = -999;
    }
    this.sparkGeom.setAttribute('position', new THREE.BufferAttribute(this.sparkPos, 3));
    this.sparkGeom.setAttribute('color', new THREE.BufferAttribute(this.sparkCol, 3));
    this.sparkPoints = new THREE.Points(
      this.sparkGeom,
      new THREE.PointsMaterial({
        size: 0.09,
        vertexColors: true,
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        sizeAttenuation: true,
      })
    );
    this.sparkPoints.frustumCulled = false;
    this.sparkPoints.renderOrder = 6;
    scene.add(this.sparkPoints);

    const closeGeom = new THREE.PlaneGeometry(2.34, 2.34);
    for (let i = 0; i < 2; i++) {
      const mat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uTime: { value: 0 },
          uOpen: { value: 1 },
          uLinked: { value: 1 },
          uBlocked: { value: 0 },
          uIntensity: { value: 1 },
          uHarmonic: { value: 12 },
          uColorMain: { value: new THREE.Color(0xf4a644) },
          uColorHot: { value: new THREE.Color(0xffe49e) },
        },
        vertexShader: PORTAL_RIM_VERT,
        fragmentShader: PORTAL_RIM_FRAG,
      });
      const mesh = new THREE.Mesh(closeGeom, mat);
      mesh.visible = false;
      mesh.renderOrder = 5;
      scene.add(mesh);
      this.closingRings.push({ active: false, mesh, age: 0, duration: 0.22, rx: 1, ry: 1 });
    }
  }

  private createBadgeSprite(label: 'A' | 'B', hexColor: number): THREE.Sprite {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d')!;
    ctx.beginPath();
    ctx.arc(32, 32, 24, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(18, 28, 38, 0.85)';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#' + hexColor.toString(16).padStart(6, '0');
    ctx.stroke();
    ctx.fillStyle = '#faf3e0';
    ctx.font = 'bold 28px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, 32, 33);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false });
    const sprite = new THREE.Sprite(mat);
    sprite.scale.set(0.36, 0.36, 1);
    sprite.renderOrder = 6;
    return sprite;
  }

  private makeRenderTarget(res: number): THREE.WebGLRenderTarget {
    return new THREE.WebGLRenderTarget(res, res, {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
    });
  }

  private createSlot(label: 'A' | 'B', mainHex: number, hotHex: number, deepHex: number): PortalVisualSlot {
    const root = new THREE.Group();
    root.visible = false;

    const cMain = new THREE.Color(mainHex);
    const cHot = new THREE.Color(hotHex);
    const cDeep = new THREE.Color(deepHex);

    const screenMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: true,
      side: THREE.FrontSide,
      uniforms: {
        uViewTex: { value: null },
        uLinked: { value: 0 },
        uTime: { value: 0 },
        uTintA: { value: cMain },
        uTintB: { value: cDeep },
        uOpen: { value: 1 },
      },
      vertexShader: PORTAL_VIEW_VERT,
      fragmentShader: PORTAL_VIEW_FRAG,
    });
    const screen = new THREE.Mesh(new THREE.CircleGeometry(1, 48), screenMat);
    screen.renderOrder = 2;

    const backMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: true,
      side: THREE.FrontSide,
      uniforms: {
        uViewTex: { value: null },
        uLinked: { value: 0 },
        uTime: { value: 0 },
        uTintA: { value: cMain },
        uTintB: { value: cDeep },
        uOpen: { value: 1 },
      },
      vertexShader: PORTAL_VIEW_VERT,
      fragmentShader: PORTAL_VIEW_FRAG,
    });
    const back = new THREE.Mesh(new THREE.CircleGeometry(1, 48), backMat);
    back.rotation.y = Math.PI;
    back.position.z = -0.004;
    back.renderOrder = 2;

    const rimMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uOpen: { value: 1 },
        uLinked: { value: 0 },
        uBlocked: { value: 0 },
        uIntensity: { value: 0.9 },
        uHarmonic: { value: label === 'A' ? 11.0 : 15.0 },
        uColorMain: { value: cMain },
        uColorHot: { value: cHot },
      },
      vertexShader: PORTAL_RIM_VERT,
      fragmentShader: PORTAL_RIM_FRAG,
    });
    const rimGeom = new THREE.PlaneGeometry(2.34, 2.34);
    const rim = new THREE.Mesh(rimGeom, rimMat);
    rim.position.z = 0.008;
    rim.renderOrder = 4;

    const rimDepthMat = rimMat.clone();
    rimDepthMat.uniforms.uHarmonic.value = label === 'A' ? 7.0 : 9.0;
    const rimDepth = new THREE.Mesh(rimGeom, rimDepthMat);
    rimDepth.position.z = -0.022;
    rimDepth.scale.setScalar(1.03);
    rimDepth.renderOrder = 4;

    const light = new THREE.PointLight(mainHex, 0, 8.5, 2.0);
    light.position.set(0, 0, 0.45);
    light.visible = false;

    const badge = this.createBadgeSprite(label, mainHex);
    badge.position.set(0, 1.18, 0.05);

    root.add(screen, back, rim, rimDepth, light, badge);

    return {
      root,
      screen,
      back,
      rim,
      rimDepth,
      light,
      badge,
      openProgress: 0,
      rtPing: [this.makeRenderTarget(768), this.makeRenderTarget(768)],
      activeReadIdx: 0,
      resolution: 768,
    };
  }

  public setCharacterAssets(assets: LoadedCharacterAssets): void {
    this.currentAssets = assets;
    if (this.playerProxy) {
      this.disposePlayerProxy();
    }
  }

  public notifyOpened(slot: 'A' | 'B', frame: PortalFrame, reducedEffects: boolean): void {
    const s = slot === 'A' ? this.slotA : this.slotB;
    s.openProgress = reducedEffects ? 1 : 0.06;
    s.screen.material.uniforms.uLinked.value = 0;
    s.back.material.uniforms.uLinked.value = 0;
    if (!reducedEffects) {
      this.spawnRimBurst(frame, slot === 'A' ? 0xf5b856 : 0x62d2f2, 26, 1.25);
    }
  }

  public notifyClosed(slot: 'A' | 'B', frame: PortalFrame, reducedEffects: boolean): void {
    if (reducedEffects) return;
    const ring = this.closingRings[slot === 'A' ? 0 : 1];
    ring.active = true;
    ring.age = 0;
    ring.duration = 0.20;
    ring.rx = frame.rx;
    ring.ry = frame.ry;
    ring.mesh.position.copy(frame.center);
    ring.mesh.quaternion.copy(frame.quaternion);
    ring.mesh.scale.set(frame.rx, frame.ry, 1);
    ring.mesh.material.uniforms.uColorMain.value.setHex(slot === 'A' ? 0xf4a644 : 0x52c7eb);
    ring.mesh.material.uniforms.uColorHot.value.setHex(slot === 'A' ? 0xffe49e : 0xbef5ff);
    ring.mesh.material.uniforms.uHarmonic.value = slot === 'A' ? 11 : 15;
    ring.mesh.visible = true;
    this.spawnRimBurst(frame, slot === 'A' ? 0xf5b856 : 0x62d2f2, 20, -0.85);
  }

  public notifyCrossing(src: PortalFrame, dst: PortalFrame, isAtoB: boolean, reducedEffects: boolean): void {
    if (reducedEffects) return;
    this.spawnRimBurst(src, isAtoB ? 0xf5b856 : 0x62d2f2, 24, 1.45);
    this.spawnRimBurst(dst, isAtoB ? 0x62d2f2 : 0xf5b856, 24, 1.45);
    this.slotA.light.intensity = Math.max(this.slotA.light.intensity, 3.2);
    this.slotB.light.intensity = Math.max(this.slotB.light.intensity, 3.2);
  }

  private spawnRimBurst(frame: PortalFrame, hexColor: number, count: number, radialPush = 0): void {
    const col = this.tmpSparkCol.setHex(hexColor);
    for (let i = 0; i < count; i++) {
      const idx = this.nextSpark;
      this.nextSpark = (this.nextSpark + 1) % this.sparksCount;
      const ang = Math.random() * Math.PI * 2;
      const vx = Math.cos(ang);
      const vy = Math.sin(ang);
      const p = this.tmpSparkPt
        .copy(frame.center)
        .addScaledVector(frame.right, vx * frame.rx)
        .addScaledVector(frame.up, vy * frame.ry);
      this.sparkPos[idx * 3] = p.x;
      this.sparkPos[idx * 3 + 1] = p.y;
      this.sparkPos[idx * 3 + 2] = p.z;

      const tangent = this.tmpSparkTan.copy(frame.right).multiplyScalar(-vy).addScaledVector(frame.up, vx).normalize();
      const tangSpd = 1.6 + Math.random() * 2.8;
      const normSpd = (Math.random() - 0.5) * 1.3;
      this.sparkVel[idx * 3] = tangent.x * tangSpd + frame.normal.x * normSpd + (frame.right.x * vx + frame.up.x * vy) * radialPush;
      this.sparkVel[idx * 3 + 1] = tangent.y * tangSpd + frame.normal.y * normSpd + (frame.right.y * vx + frame.up.y * vy) * radialPush;
      this.sparkVel[idx * 3 + 2] = tangent.z * tangSpd + frame.normal.z * normSpd + (frame.right.z * vx + frame.up.z * vy) * radialPush;
      this.sparkCol[idx * 3] = col.r;
      this.sparkCol[idx * 3 + 1] = col.g;
      this.sparkCol[idx * 3 + 2] = col.b;
      this.sparkAge[idx] = 0;
      this.sparkLife[idx] = 0.26 + Math.random() * 0.28;
    }
  }

  private ensureTargetResolution(slot: PortalVisualSlot, res: number): void {
    if (slot.resolution === res) return;
    slot.resolution = res;
    slot.rtPing[0].setSize(res, res);
    slot.rtPing[1].setSize(res, res);
  }

  public update(
    dt: number,
    portalA: PortalFrame | null,
    portalB: PortalFrame | null,
    preview: { active: boolean; valid: boolean; frame: PortalFrame | null; slot: 'A' | 'B' },
    blockedWarningA: boolean,
    blockedWarningB: boolean,
    settings: PortalsSettings,
    reducedEffects: boolean
  ): void {
    this.elapsed += dt;
    const linked = !!(portalA && portalB);

    const updateSlot = (slot: PortalVisualSlot, frame: PortalFrame | null, blockedWarn: boolean, colorHex: number) => {
      if (!frame) {
        slot.root.visible = false;
        slot.light.visible = false;
        slot.light.intensity = 0;
        slot.openProgress = 0;
        return;
      }
      slot.root.visible = true;
      slot.openProgress = reducedEffects ? 1 : Math.min(1, slot.openProgress + dt / 0.21);
      // Crisp elastic activation settle (slight 5% overshoot before settling to 1.0)
      const p = slot.openProgress;
      const ease = p < 1 ? 1 - Math.pow(1 - p, 3) + Math.sin(p * Math.PI) * 0.055 : 1;
      slot.root.position.copy(frame.center);
      slot.root.quaternion.copy(frame.quaternion);
      slot.screen.scale.set(frame.rx * ease, frame.ry * ease, 1);
      slot.back.scale.set(frame.rx * ease, frame.ry * ease, 1);
      slot.rim.scale.set(frame.rx * ease, frame.ry * ease, 1);
      slot.rimDepth.scale.set(frame.rx * ease * 1.03, frame.ry * ease * 1.03, 1);
      slot.badge.position.set(0, frame.ry * ease + 0.22, 0.05);

      const useLight = !reducedEffects && settings.effectIntensity > 0.1;
      slot.light.visible = useLight;
      slot.light.intensity = useLight
        ? (linked ? 1.35 : 0.85) * settings.effectIntensity * Math.min(1, p * 1.5) * (0.92 + 0.08 * Math.sin(this.elapsed * 6.5))
        : 0;

      if (!linked) {
        slot.screen.material.uniforms.uLinked.value = 0;
        slot.back.material.uniforms.uLinked.value = 0;
      }
      slot.screen.material.uniforms.uTime.value = this.elapsed;
      slot.screen.material.uniforms.uOpen.value = Math.min(1, ease);
      slot.back.material.uniforms.uTime.value = this.elapsed;
      slot.back.material.uniforms.uOpen.value = Math.min(1, ease);
      slot.rim.material.uniforms.uTime.value = this.elapsed;
      slot.rim.material.uniforms.uOpen.value = Math.min(1, ease);
      slot.rim.material.uniforms.uLinked.value = linked ? 1 : 0;
      slot.rim.material.uniforms.uBlocked.value = blockedWarn ? 1 : 0;
      slot.rim.material.uniforms.uIntensity.value = settings.effectIntensity;
      slot.rimDepth.material.uniforms.uTime.value = this.elapsed * 0.85;
      slot.rimDepth.material.uniforms.uOpen.value = Math.min(1, ease) * 0.52;
      slot.rimDepth.material.uniforms.uLinked.value = linked ? 1 : 0;
      slot.rimDepth.material.uniforms.uBlocked.value = blockedWarn ? 1 : 0;
      slot.rimDepth.material.uniforms.uIntensity.value = settings.effectIntensity * 0.72;

      if (!reducedEffects && Math.random() < dt * (linked ? 22 : 11) * settings.effectIntensity) {
        this.spawnRimBurst(frame, colorHex, 1, 0.35);
      }
    };

    updateSlot(this.slotA, portalA, blockedWarningA, 0xf5b856);
    updateSlot(this.slotB, portalB, blockedWarningB, 0x62d2f2);

    for (const cRing of this.closingRings) {
      if (!cRing.active) continue;
      cRing.age += dt;
      const t = cRing.age / cRing.duration;
      if (t >= 1) {
        cRing.active = false;
        cRing.mesh.visible = false;
        continue;
      }
      const shrink = 1 - t * t;
      cRing.mesh.scale.set(Math.max(0.05, cRing.rx * shrink), Math.max(0.05, cRing.ry * shrink), 1);
      cRing.mesh.material.uniforms.uTime.value = this.elapsed * 1.8;
      cRing.mesh.material.uniforms.uOpen.value = (1 - t) * 1.1;
    }

    if (preview.active && preview.frame) {
      this.previewRoot.visible = true;
      this.previewRoot.position.copy(preview.frame.center);
      this.previewRoot.quaternion.copy(preview.frame.quaternion);
      this.previewRing.scale.set(preview.frame.rx, preview.frame.ry, 1);
      this.previewRing.material.uniforms.uTime.value = this.elapsed;
      this.previewRing.material.uniforms.uValid.value = preview.valid ? 1 : 0;
      this.previewArrow.visible = true;
    } else {
      this.previewRoot.visible = false;
    for (const cRing of this.closingRings) {
      cRing.active = false;
      cRing.mesh.visible = false;
    }
    this.slotA.light.visible = false;
    this.slotB.light.visible = false;
    }

    // Advance sparks
    let sparksDirty = false;
    for (let i = 0; i < this.sparksCount; i++) {
      if (this.sparkAge[i] >= this.sparkLife[i]) continue;
      sparksDirty = true;
      this.sparkAge[i] += dt;
      if (this.sparkAge[i] >= this.sparkLife[i]) {
        this.sparkPos[i * 3 + 1] = -999;
        continue;
      }
      this.sparkVel[i * 3 + 1] -= 1.2 * dt;
      this.sparkPos[i * 3] += this.sparkVel[i * 3] * dt;
      this.sparkPos[i * 3 + 1] += this.sparkVel[i * 3 + 1] * dt;
      this.sparkPos[i * 3 + 2] += this.sparkVel[i * 3 + 2] * dt;
    }
    if (sparksDirty) {
      this.sparkGeom.attributes.position.needsUpdate = true;
      this.sparkGeom.attributes.color.needsUpdate = true;
    }
  }

  public syncStraddlingProxies(
    straddlers: {
      kind: 'entity' | 'player';
      entity?: SliceableEntity;
      playerChar?: SorcererCharacter;
      playerRoot?: THREE.Group;
      src: PortalFrame;
      dst: PortalFrame;
      entrySide?: 1 | -1;
      exitSide?: 1 | -1;
    }[]
  ): void {
    const activeIds = new Set<number>();
    let playerStraddling = false;

    for (const s of straddlers) {
      const entrySide = s.entrySide ?? 1;
      const exitSide = s.exitSide ?? 1;
      if (s.kind === 'entity' && s.entity) {
        activeIds.add(s.entity.id);
        this.updateEntityStraddle(s.entity, s.src, s.dst, entrySide, exitSide);
      } else if (s.kind === 'player' && s.playerChar && s.playerRoot) {
        playerStraddling = true;
        this.updatePlayerStraddle(s.playerChar, s.playerRoot, s.src, s.dst, entrySide, exitSide);
      }
    }

    for (const id of Array.from(this.activeEntityClips.keys())) {
      if (!activeIds.has(id)) {
        this.restoreAndDisposeEntityClip(id);
      }
    }
    if (!playerStraddling) {
      this.restorePlayerClips();
    }
  }

  private cloneClippingMaterials(
    sourceMat: THREE.Material | THREE.Material[],
    plane: THREE.Plane,
    tracker: THREE.Material[]
  ): THREE.Material | THREE.Material[] {
    if (Array.isArray(sourceMat)) {
      return sourceMat.map((m) => {
        const c = m.clone();
        c.clippingPlanes = [plane];
        tracker.push(c);
        return c;
      });
    }
    const c = sourceMat.clone();
    c.clippingPlanes = [plane];
    tracker.push(c);
    return c;
  }

  private updateEntityStraddle(
    entity: SliceableEntity,
    src: PortalFrame,
    dst: PortalFrame,
    entrySide: 1 | -1,
    exitSide: 1 | -1
  ): void {
    const flipY = entrySide === exitSide;
    const entNormal = src.normal.clone().multiplyScalar(entrySide);
    const exitNormal = dst.normal.clone().multiplyScalar(exitSide);
    const entPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(entNormal, src.center);
    const exitPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(exitNormal, dst.center);

    let rec = this.activeEntityClips.get(entity.id);
    if (!rec) {
      const originalMaterials = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
      const clippedOriginalMaterials: THREE.Material[] = [];
      const proxyMaterials: THREE.Material[] = [];
      const proxyGroup = new THREE.Group();

      entity.mesh.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          originalMaterials.set(obj, obj.material);
          obj.material = this.cloneClippingMaterials(obj.material, entPlane, clippedOriginalMaterials);

          const pMesh = new THREE.Mesh(obj.geometry, this.cloneClippingMaterials(originalMaterials.get(obj)!, exitPlane, proxyMaterials));
          pMesh.castShadow = false;
          pMesh.receiveShadow = true;
          pMesh.position.copy(obj.position);
          pMesh.quaternion.copy(obj.quaternion);
          pMesh.scale.copy(obj.scale);
          proxyGroup.add(pMesh);
        }
      });

      this.scene.add(proxyGroup);
      rec = {
        entity,
        originalMaterials,
        clippedOriginalMaterials,
        proxyGroup,
        proxyMaterials,
      };
      this.activeEntityClips.set(entity.id, rec);
    } else {
      for (const m of rec.clippedOriginalMaterials) {
        m.clippingPlanes = [entPlane];
      }
      for (const m of rec.proxyMaterials) {
        m.clippingPlanes = [exitPlane];
      }
    }

    const matM = computePortalTransferMatrix(src, dst, this.tmpMat4, flipY);
    const mappedPos = entity.mesh.position.clone().applyMatrix4(matM);
    const qM = computePortalTransferQuaternion(src, dst, this.tmpQuat, flipY);
    const mappedQuat = qM.multiply(entity.mesh.quaternion);
    rec.proxyGroup.position.copy(mappedPos);
    rec.proxyGroup.quaternion.copy(mappedQuat);
    rec.proxyGroup.scale.copy(entity.mesh.scale);
  }

  private restoreAndDisposeEntityClip(entityId: number): void {
    const rec = this.activeEntityClips.get(entityId);
    if (!rec) return;
    for (const [mesh, origMat] of rec.originalMaterials.entries()) {
      mesh.material = origMat;
    }
    for (const m of rec.clippedOriginalMaterials) m.dispose();
    for (const m of rec.proxyMaterials) m.dispose();
    rec.proxyGroup.removeFromParent();
    this.activeEntityClips.delete(entityId);
  }

  private updatePlayerStraddle(
    playerChar: SorcererCharacter,
    playerRoot: THREE.Group,
    src: PortalFrame,
    dst: PortalFrame,
    entrySide: 1 | -1,
    exitSide: 1 | -1
  ): void {
    if (!this.currentAssets) return;
    const flipY = entrySide === exitSide;
    this.entranceClipPlane.setFromNormalAndCoplanarPoint(src.normal.clone().multiplyScalar(entrySide), src.center);
    this.exitClipPlane.setFromNormalAndCoplanarPoint(dst.normal.clone().multiplyScalar(exitSide), dst.center);

    if (!this.playerOriginalClips) {
      this.playerOriginalClips = new Map();
      this.playerClonedMats = [];
      playerRoot.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          this.playerOriginalClips!.set(obj, obj.material);
          obj.material = this.cloneClippingMaterials(obj.material, this.entranceClipPlane, this.playerClonedMats);
        }
      });
    } else {
      for (const m of this.playerClonedMats) {
        m.clippingPlanes = [this.entranceClipPlane];
      }
    }

    if (!this.playerProxy) {
      const root = new THREE.Group();
      const pivot = new THREE.Group();
      const model = cloneCharacterModel(this.currentAssets.model);
      const mats: THREE.Material[] = [];
      model.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.castShadow = false;
          obj.receiveShadow = true;
          obj.material = this.cloneClippingMaterials(obj.material, this.exitClipPlane, mats);
        }
      });
      pivot.add(model);
      root.add(pivot);
      this.scene.add(root);
      this.playerProxy = { root, pivot, model, mats };
    } else {
      for (const m of this.playerProxy.mats) {
        m.clippingPlanes = [this.exitClipPlane];
      }
    }

    playerChar.copyVisualPoseTo(this.playerProxy.model);
    const matM = computePortalTransferMatrix(src, dst, this.tmpMat4, flipY);
    this.playerProxy.root.visible = playerRoot.visible;
    this.playerProxy.root.position.copy(playerRoot.position).applyMatrix4(matM);
    const qM = computePortalTransferQuaternion(src, dst, this.tmpQuat, flipY);
    this.playerProxy.root.quaternion.copy(qM).multiply(playerRoot.quaternion);
    this.playerProxy.root.scale.copy(playerRoot.scale);
  }

  private restorePlayerClips(): void {
    if (this.playerOriginalClips) {
      for (const [mesh, orig] of this.playerOriginalClips.entries()) {
        mesh.material = orig;
      }
      for (const m of this.playerClonedMats) m.dispose();
      this.playerClonedMats.length = 0;
      this.playerOriginalClips = null;
    }
    if (this.playerProxy) {
      this.playerProxy.root.visible = false;
    }
  }

  private disposePlayerProxy(): void {
    this.restorePlayerClips();
    if (this.playerProxy) {
      this.playerProxy.root.removeFromParent();
      for (const m of this.playerProxy.mats) m.dispose();
      this.playerProxy = null;
    }
  }

  private isPortalVisibleToCamera(frame: PortalFrame, cam: THREE.PerspectiveCamera, mode: 'free' | 'surface'): boolean {
    const d = this.tmpVec.subVectors(cam.position, frame.center).dot(frame.normal);
    if (mode === 'surface' && d <= -0.15) return false;
    cam.updateMatrixWorld();
    this.projScreen.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projScreen);
    const radius = Math.max(frame.rx, frame.ry) * 1.1;
    const sphere = new THREE.Sphere(frame.center, radius);
    return this.frustum.intersectsSphere(sphere);
  }

  public renderPortalViews(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    mainCamera: THREE.PerspectiveCamera,
    portalA: PortalFrame | null,
    portalB: PortalFrame | null,
    settings: PortalsSettings,
    quality: QualityPreset,
    modeA: 'free' | 'surface' = 'free',
    modeB: 'free' | 'surface' = 'free'
  ): void {
    if (!portalA || !portalB) {
      renderer.localClippingEnabled = this.activeEntityClips.size > 0 || this.playerOriginalClips !== null;
      return;
    }

    const res =
      settings.portalResolution === '512'
        ? 512
        : settings.portalResolution === '768'
          ? 768
          : settings.portalResolution === '1024'
            ? 1024
            : quality === 'low'
              ? 512
              : quality === 'medium'
                ? 768
                : 1024;
    this.ensureTargetResolution(this.slotA, res);
    this.ensureTargetResolution(this.slotB, res);

    const maxDepth = quality === 'low' ? 0 : Math.min(2, settings.recursionDepth);
    const visA = this.isPortalVisibleToCamera(portalA, mainCamera, modeA);
    const visB = this.isPortalVisibleToCamera(portalB, mainCamera, modeB);
    if (!visA && !visB) {
      renderer.localClippingEnabled = this.activeEntityClips.size > 0 || this.playerOriginalClips !== null;
      return;
    }

    const prevTarget = renderer.getRenderTarget();
    const prevShadowAuto = renderer.shadowMap.autoUpdate;
    const prevXr = renderer.xr.enabled;
    const prevToneMapping = renderer.toneMapping;
    const prevLocalClip = renderer.localClippingEnabled;
    const prevPreviewVis = this.previewRoot.visible;

    mainCamera.updateMatrixWorld(true);
    this.virtualCamera.fov = mainCamera.fov;
    this.virtualCamera.aspect = mainCamera.aspect;
    this.virtualCamera.near = mainCamera.near;
    this.virtualCamera.far = mainCamera.far;

    const renderEndpoint = (
      viewSlot: PortalVisualSlot,
      src: PortalFrame,
      dst: PortalFrame,
      dstMode: 'free' | 'surface',
      directlyVisible: boolean
    ) => {
      const dist = mainCamera.position.distanceTo(src.center);
      if (!directlyVisible && dist > 48) return;
      const effectiveDepth = !directlyVisible || dist > 28 ? 0 : maxDepth;

      const dCam = this.tmpVec.subVectors(mainCamera.position, src.center).dot(src.normal);
      const entrySide: 1 | -1 = dCam >= 0 ? 1 : -1;
      const exitSide: 1 | -1 = dstMode === 'surface' ? 1 : entrySide;
      const flipY = entrySide === exitSide;
      const exitNormal = dst.normal.clone().multiplyScalar(exitSide);
      const activeFace = entrySide > 0 ? viewSlot.screen : viewSlot.back;
      const oppositeFace = entrySide > 0 ? viewSlot.back : viewSlot.screen;

      // Reset screen linked state at deepest level so it renders fallback swirl cleanly without feedback
      activeFace.material.uniforms.uLinked.value = 0;
      oppositeFace.material.uniforms.uLinked.value = 0;

      let camWorld = mainCamera.matrixWorld.clone();
      const stack: THREE.Matrix4[] = [];
      for (let d = 0; d <= effectiveDepth; d++) {
        camWorld = mapCameraMatrixThroughPortal(camWorld, src, dst, new THREE.Matrix4(), flipY);
        stack.push(camWorld);
      }

      for (let d = effectiveDepth; d >= 0; d--) {
        const vMat = stack[d];
        vMat.decompose(this.virtualCamera.position, this.virtualCamera.quaternion, this.tmpScale);
        this.virtualCamera.scale.set(1, 1, 1);
        this.virtualCamera.updateMatrixWorld(true);
        this.virtualCamera.matrixWorldInverse.copy(this.virtualCamera.matrixWorld).invert();

        this.virtualCamera.projectionMatrix.copy(mainCamera.projectionMatrix);
        const oblique = computeObliqueProjectionMatrix(
          mainCamera.projectionMatrix,
          this.virtualCamera.matrixWorldInverse,
          dst.center,
          exitNormal
        );
        if (oblique) {
          this.virtualCamera.projectionMatrix.copy(oblique);
        }
        this.virtualCamera.projectionMatrixInverse.copy(this.virtualCamera.projectionMatrix).invert();

        const writeIdx = (viewSlot.activeReadIdx + 1) % 2;
        const target = viewSlot.rtPing[writeIdx];

        const prevSrcVis = viewSlot.screen.visible;
        const prevBackVis = viewSlot.back.visible;
        // Hide self faces on base capture (when d === effectiveDepth) so it can't read its own write target
        if (d === effectiveDepth) {
          viewSlot.screen.visible = false;
          viewSlot.back.visible = false;
        } else {
          activeFace.material.uniforms.uViewTex.value = viewSlot.rtPing[viewSlot.activeReadIdx].texture;
          activeFace.material.uniforms.uLinked.value = 1;
        }

        renderer.setRenderTarget(target);
        renderer.clear();
        renderer.render(scene, this.virtualCamera);

        viewSlot.screen.visible = prevSrcVis;
        viewSlot.back.visible = prevBackVis;
        viewSlot.activeReadIdx = writeIdx;
      }

      activeFace.material.uniforms.uViewTex.value = viewSlot.rtPing[viewSlot.activeReadIdx].texture;
      activeFace.material.uniforms.uLinked.value = 1;
    };

    try {
      this.previewRoot.visible = false;
      renderer.shadowMap.autoUpdate = false;
      renderer.xr.enabled = false;
      renderer.toneMapping = THREE.NoToneMapping;
      renderer.localClippingEnabled = this.activeEntityClips.size > 0 || this.playerOriginalClips !== null;

      // Capture views for A and B (directly visible endpoints at requested recursion depth, partner at depth 0)
      renderEndpoint(this.slotA, portalA, portalB, modeB, visA);
      renderEndpoint(this.slotB, portalB, portalA, modeA, visB);
    } finally {
      this.previewRoot.visible = prevPreviewVis;
      renderer.setRenderTarget(prevTarget);
      renderer.shadowMap.autoUpdate = prevShadowAuto;
      renderer.xr.enabled = prevXr;
      renderer.toneMapping = prevToneMapping;
      renderer.localClippingEnabled = prevLocalClip || this.activeEntityClips.size > 0 || this.playerOriginalClips !== null;
    }
  }

  public hideEndpoint(id: 'A' | 'B'): void {
    const slot = id === 'A' ? this.slotA : this.slotB;
    slot.root.visible = false;
    slot.light.visible = false;
    slot.openProgress = 0;
  }

  public clear(): void {
    this.hideEndpoint('A');
    this.hideEndpoint('B');
    this.previewRoot.visible = false;
    for (const cRing of this.closingRings) {
      cRing.active = false;
      cRing.mesh.visible = false;
    }

    for (const id of Array.from(this.activeEntityClips.keys())) {
      this.restoreAndDisposeEntityClip(id);
    }
    this.restorePlayerClips();

    for (let i = 0; i < this.sparksCount; i++) {
      this.sparkAge[i] = 10;
      this.sparkPos[i * 3 + 1] = -999;
    }
    this.sparkGeom.attributes.position.needsUpdate = true;
  }

  public dispose(): void {
    this.clear();
    this.disposePlayerProxy();
    this.slotA.rtPing[0].dispose();
    this.slotA.rtPing[1].dispose();
    this.slotB.rtPing[0].dispose();
    this.slotB.rtPing[1].dispose();
    this.slotA.root.removeFromParent();
    this.slotB.root.removeFromParent();
    this.previewRoot.removeFromParent();
    this.sparkPoints.removeFromParent();
    for (const cRing of this.closingRings) {
      cRing.mesh.removeFromParent();
      cRing.mesh.material.dispose();
    }
    if (this.closingRings[0]) this.closingRings[0].mesh.geometry.dispose();
  }
}
