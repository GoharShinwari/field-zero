import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { Pass } from 'three/examples/jsm/postprocessing/Pass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { CHARACTERS, CharacterId, CONFIG, PropMaterialKind, QUALITY_PRESETS, QualityPreset } from './config';
import { CutChips } from './cutChips';
import { ImpactCue } from './impact';

interface ActiveRibbon {
  origin: THREE.Vector3;
  dirA: THREE.Vector3;
  dirB: THREE.Vector3;
  normal: THREE.Vector3;
  maxRange: number;
  distance: number;
  tailMs: number;
  freshTail: boolean;
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
}

interface ActiveSeam {
  obj: THREE.Line;
  mat: THREE.LineBasicMaterial;
  ageMs: number;
  durationMs: number;
}

interface ActivePlaneGlint {
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  ageMs: number;
  durationMs: number;
}

interface DustParticle {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  maxAge: number;
  gravityScale: number;
  drag: number;
  worldTime: boolean;
}

interface DistortionWave {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  ageMs: number;
  durationMs: number;
  strength: number;
}

class ViewmodelOverlayPass extends Pass {
  private vmScene: THREE.Scene;
  private vmCamera: THREE.PerspectiveCamera;
  public showViewmodel = false;

  constructor(vmScene: THREE.Scene, vmCamera: THREE.PerspectiveCamera) {
    super();
    this.vmScene = vmScene;
    this.vmCamera = vmCamera;
    this.needsSwap = false;
  }

  public override render(
    renderer: THREE.WebGLRenderer,
    _writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget
  ): void {
    if (!this.showViewmodel) return;
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(this.renderToScreen ? null : readBuffer);
    renderer.clearDepth();
    renderer.render(this.vmScene, this.vmCamera);
    renderer.autoClear = prevAutoClear;
  }

  public override dispose(): void {
    // Nothing owned to dispose
  }
}

const SLASH_RIBBON_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

// Dismantle uses a thin luminous edge over a directional textured wake.
// Razor-thin luminous silver-white edge + crisp obsidian shadow rim + directional air-cleave wake streaks
const SLASH_RIBBON_FRAG = /* glsl */ `
  uniform float uOpacity;
  uniform float uProgress;
  uniform float uSeed;
  uniform sampler2D uSlashTexture;
  varying vec2 vUv;

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  void main() {
    float spanTaper = pow(smoothstep(0.0, 0.14, vUv.x) * (1.0 - smoothstep(0.86, 1.0, vUv.x)), 0.78);
    float y = clamp(vUv.y, 0.0, 1.0);

    // High-frequency supersonic blade serrations & shear wake
    float streakCoord = vUv.x * 48.0 + uSeed * 19.0;
    float streakNoise = 0.62 + 0.38 * sin(streakCoord + y * 11.0 + uProgress * 24.0);
    float fineStreak = smoothstep(0.28, 0.94, hash12(vec2(floor(vUv.x * 74.0 + uSeed), floor(y * 10.0))));

    // Blazing razor edge (y -> 1.0), vivid crimson blade halo, deep obsidian ink vacuum behind
    float razorCore = smoothstep(0.915, 0.994, y);
    float scarletEdge = smoothstep(0.76, 0.945, y) * (0.75 + 0.25 * streakNoise);
    float darkWake = smoothstep(0.24, 0.74, y) * (1.0 - smoothstep(0.88, 0.985, y));

    vec3 obsidianWake = vec3(0.04, 0.012, 0.024);
    vec3 crimsonAura = vec3(1.22, 0.14, 0.24);
    vec3 whiteBlade = vec3(1.68, 1.54, 1.50);

    vec3 col = mix(obsidianWake, crimsonAura, scarletEdge);
    col = mix(col, whiteBlade, razorCore);
    col += crimsonAura * fineStreak * smoothstep(0.22, 0.92, y) * 0.28;

    float grain = texture2D(uSlashTexture, vec2(vUv.x, vUv.y)).a;
    float wakeAlpha = darkWake * (0.48 + 0.16 * streakNoise + grain * 0.22);
    float haloAlpha = scarletEdge * 0.68;
    float coreAlpha = razorCore * 0.99;

    float alpha = max(wakeAlpha, max(haloAlpha, coreAlpha)) * spanTaper * uOpacity;
    if (alpha < 0.012) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

const PLANE_GLINT_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const PLANE_GLINT_FRAG = /* glsl */ `
  uniform float uLife;
  varying vec2 vUv;

  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float r = length(p);
    if (r > 1.0) discard;

    float progress = 1.0 - uLife;
    float ringPos = mix(0.22, 0.96, progress);
    float ring = exp(-pow((r - ringPos) * 16.0, 2.0));
    float crossSlash = exp(-abs(p.y) * 34.0) * smoothstep(1.0, 0.08, abs(p.x));
    float perpPinch = exp(-abs(p.x) * 26.0) * exp(-abs(p.y) * 10.0);

    vec3 col = mix(vec3(1.18, 0.16, 0.28), vec3(1.75, 1.62, 1.56), clamp(crossSlash + perpPinch * 0.7, 0.0, 1.0));
    float alpha = (ring * 0.46 + crossSlash * 0.92 + perpPinch * 0.45) * pow(uLife, 1.25) * (1.0 - smoothstep(0.72, 1.0, r));
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

const DISTORTION_GRADE_SHADER = {
  uniforms: {
    tDiffuse: { value: null },
    uAspect: { value: 1.77 },
    uFocusAmount: { value: 0.0 },
    uPerceptionAmount: { value: 0.0 },
    uPerceptionPulse: { value: 0.0 },
    uTeleportPulse: { value: 0.0 },
    uFlightPressure: { value: 0.0 },
    uTimeStopAmount: { value: 0.0 },
    uRewindAmount: { value: 0.0 },
    uDistortStrength: { value: 1.0 },
    uWaveSegments: {
      value: [
        new THREE.Vector4(0, 0, 0, 0),
        new THREE.Vector4(0, 0, 0, 0),
        new THREE.Vector4(0, 0, 0, 0),
        new THREE.Vector4(0, 0, 0, 0),
        new THREE.Vector4(0, 0, 0, 0),
      ],
    },
    uWaveLife: { value: [0, 0, 0, 0, 0] },
    uWaveStrength: { value: [1, 1, 1, 1, 1] },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uAspect;
    uniform float uFocusAmount;
    uniform float uPerceptionAmount;
    uniform float uPerceptionPulse;
    uniform float uTeleportPulse;
    uniform float uFlightPressure;
    uniform float uTimeStopAmount;
    uniform float uRewindAmount;
    uniform float uDistortStrength;
    uniform vec4 uWaveSegments[5];
    uniform float uWaveLife[5];
    uniform float uWaveStrength[5];
    varying vec2 vUv;

    void main() {
      vec2 uv = vUv;
      vec2 offset = vec2(0.0);

      if (uDistortStrength > 0.001) {
        if (uPerceptionPulse > 0.001) {
          vec2 pCenter = (uv - vec2(0.5)) * vec2(uAspect, 1.0);
          float pRad = length(pCenter);
          float front = mix(0.08, 0.92, 1.0 - uPerceptionPulse);
          float ring = (pRad - front) * 26.0;
          offset += normalize(pCenter + vec2(0.0001)) * exp(-ring * ring) * sin(ring * 2.4)
            * uPerceptionPulse * uDistortStrength * 0.0032;
        }
        if (uTeleportPulse > 0.001) {
          vec2 tCenter = (uv - vec2(0.5)) * vec2(uAspect, 1.0);
          float tRad = length(tCenter);
          float edgeBand = smoothstep(0.26, 0.92, tRad);
          offset -= normalize(tCenter + vec2(0.0001)) * edgeBand * uTeleportPulse * uDistortStrength * 0.0024;
        }
        if (uFlightPressure > 0.001) {
          vec2 center = (uv - vec2(0.5, 0.49)) * vec2(uAspect, 1.0);
          float radius = length(center);
          float front = mix(0.11, 0.85, 1.0 - uFlightPressure);
          float band = (radius - front) * 29.0;
          offset += normalize(center + vec2(0.0001)) * exp(-band * band) * sin(band * 2.8)
            * uFlightPressure * uDistortStrength * 0.004;
        }
        for (int i = 0; i < 5; i++) {
          float life = uWaveLife[i];
          if (life <= 0.001) continue;

          vec2 a = uWaveSegments[i].xy;
          vec2 b = uWaveSegments[i].zw;
          vec2 ab = b - a;
          float lenSq = dot(ab, ab);
          if (lenSq < 1e-5) continue;

          vec2 p = uv - a;
          float t = clamp(dot(p, ab) / lenSq, 0.0, 1.0);
          vec2 closest = a + ab * t;
          vec2 diff = uv - closest;
          diff.x *= uAspect;
          float d = length(diff);

          float band = exp(-d * 46.0) * sin(d * 175.0 - (1.0 - life) * 26.0);
          float taper = sin(t * 3.14159265);
          vec2 nDir = normalize(diff + vec2(1e-4));
          offset += nDir * band * taper * life * 0.0048 * uWaveStrength[i] * uDistortStrength;
        }
      }

      vec2 sampleUv = clamp(uv + offset, vec2(0.001), vec2(0.999));
      vec4 texel = texture2D(tDiffuse, sampleUv);

      if (uFocusAmount > 0.001) {
        // Keep central targeting field sharp & vivid while desaturating & cooling periphery
        vec2 centered = uv - vec2(0.5);
        centered.x *= uAspect * 0.65;
        float rad = length(centered);
        float periph = smoothstep(0.18, 0.88, rad);

        // Subtle peripheral chromatic micro-shift during Focus perception
        if (uDistortStrength > 0.001) {
          vec2 caOffset = normalize(centered + vec2(1e-4)) * periph * uFocusAmount * 0.0016;
          float rCh = texture2D(tDiffuse, clamp(sampleUv + caOffset, vec2(0.001), vec2(0.999))).r;
          float bCh = texture2D(tDiffuse, clamp(sampleUv - caOffset, vec2(0.001), vec2(0.999))).b;
          texel.r = mix(texel.r, rCh, 0.55);
          texel.b = mix(texel.b, bCh, 0.55);
        }

        float luma = dot(texel.rgb, vec3(0.299, 0.587, 0.114));
        vec3 coolMono = vec3(luma) * vec3(1.01, 0.92, 0.96);
        float desatAmt = uFocusAmount * (0.10 + 0.54 * periph);
        texel.rgb = mix(texel.rgb, coolMono, desatAmt);
        // Subtle crisp contrast boost in Focus
        texel.rgb = mix(texel.rgb, (texel.rgb - 0.5) * 1.08 + 0.5, uFocusAmount * 0.45);
      }

      if (uPerceptionAmount > 0.001) {
        vec2 pCentered = uv - vec2(0.5);
        pCentered.x *= uAspect * 0.65;
        float rad = length(pCentered);
        float periph = smoothstep(0.24, 0.95, rad);
        float luma = dot(texel.rgb, vec3(0.299, 0.587, 0.114));
        vec3 coolSilver = vec3(luma) * vec3(0.86, 0.97, 1.12);
        float desatAmt = uPerceptionAmount * (0.25 + 0.27 * periph);
        texel.rgb = mix(texel.rgb, coolSilver, desatAmt);
        texel.rgb = mix(texel.rgb, (texel.rgb - 0.5) * 1.06 + 0.5, uPerceptionAmount * 0.35);
        // Gentle cool peripheral framing; keep center bright and clear
        float edgeShade = periph * uPerceptionAmount * 0.20;
        texel.rgb = mix(texel.rgb, vec3(0.08, 0.14, 0.19), edgeShade);
      }

      if (uTeleportPulse > 0.001) {
        vec2 tCentered = uv - vec2(0.5);
        tCentered.x *= uAspect * 0.65;
        float tRad = length(tCentered);
        float tEdge = smoothstep(0.32, 0.95, tRad);
        texel.rgb = mix(texel.rgb, vec3(0.18, 0.16, 0.34), tEdge * uTeleportPulse * 0.14);
      }

      if (uTimeStopAmount > 0.001) {
        vec2 tsCentered = uv - vec2(0.5);
        tsCentered.x *= uAspect * 0.65;
        float tsRad = length(tsCentered);
        float tsPeriph = smoothstep(0.28, 0.96, tsRad);
        float luma = dot(texel.rgb, vec3(0.299, 0.587, 0.114));
        vec3 stasisTint = vec3(luma) * vec3(0.86, 0.96, 1.10);
        texel.rgb = mix(texel.rgb, stasisTint, uTimeStopAmount * (0.24 + 0.34 * tsPeriph));
        texel.rgb = mix(texel.rgb, vec3(0.12, 0.22, 0.32), tsPeriph * uTimeStopAmount * 0.18);
      }

      if (uRewindAmount > 0.001) {
        vec2 rwCentered = uv - vec2(0.5);
        rwCentered.x *= uAspect * 0.65;
        float rwRad = length(rwCentered);
        float rwPeriph = smoothstep(0.25, 0.95, rwRad);
        float luma = dot(texel.rgb, vec3(0.299, 0.587, 0.114));
        vec3 amberChrono = vec3(luma) * vec3(1.14, 1.01, 0.80);
        texel.rgb = mix(texel.rgb, amberChrono, uRewindAmount * (0.28 + 0.32 * rwPeriph));
        texel.rgb = mix(texel.rgb, vec3(0.24, 0.17, 0.07), rwPeriph * uRewindAmount * 0.22);
      }

      gl_FragColor = texel;
    }
  `,
};

export class EffectsManager {
  private scene: THREE.Scene;
  private renderer: THREE.WebGLRenderer;
  private camera: THREE.PerspectiveCamera;
  private ribbons: ActiveRibbon[] = [];
  private seams: ActiveSeam[] = [];
  private planeGlints: ActivePlaneGlint[] = [];
  private distortionWaves: DistortionWave[] = [];

  private dustPool: DustParticle[] = [];
  private dustGeometry: THREE.BufferGeometry;
  private dustPositions: Float32Array;
  private dustColors: Float32Array;
  private dustPoints: THREE.Points;
  private readonly cutChips: CutChips;
  private readonly castLight: THREE.Sprite;

  private focusMotesGeom!: THREE.BufferGeometry;
  private focusMotesMat!: THREE.PointsMaterial;
  private focusMotesPoints!: THREE.Points;
  private focusMotePhase: Float32Array;
  private focusMotePositions: Float32Array;
  private readonly focusMoteCount = 28;

  private composer!: EffectComposer;
  private renderTarget: THREE.WebGLRenderTarget | null = null;
  private vmPass!: ViewmodelOverlayPass;
  private bloomPass!: UnrealBloomPass;
  private distortGradePass!: ShaderPass;

  public baseFov = CONFIG.vfx.baseFov;
  private currentFov = CONFIG.vfx.baseFov;
  private fovKick = 0;
  private focusBlend = 0;
  private teleportPulse = 0;
  private flightPressure = 0;
  private shakeTimeLeft = 0;
  private shakeDuration = 0.09;
  private shakeStrength = 0;
  private readonly flightJolt = new THREE.Vector2();

  public viewmodelScene = new THREE.Scene();
  public viewmodelCamera = new THREE.PerspectiveCamera(50, 1, 0.05, 5);
  private handRoot = new THREE.Group();
  private fingerGroup = new THREE.Group();
  private focusSigilMesh!: THREE.Mesh;
  private focusSigilMat!: THREE.MeshBasicMaterial;
  private handAction: 'idle' | 'focus' | 'quick' | 'release' | 'teleport_aim' | 'teleport_snap' | 'swap_aim' | 'swap_snap' | 'spatial_aim' | 'spatial_snap' = 'idle';
  private handSpatialColor = 0x8cc8ff;
  private handReleaseAge = 0;
  private handSlashAngle = 0;
  private handFocusBlend = 0;
  private handTeleportIsAir = false;
  private idleBob = 0;

  public reducedEffects = false;
  public cameraMotion = 1.0;
  public bloomIntensity = 1.0;
  public qualityPreset: QualityPreset = 'high';
  public renderScale = 1.0;
  private pixelRatioCap = QUALITY_PRESETS.high.pixelRatioCap;
  private dustDensity = QUALITY_PRESETS.high.dustDensity;
  private msaaSamples = QUALITY_PRESETS.high.msaaSamples;

  private readonly arcSegments = 28;
  private static readonly planeGlintGeom = new THREE.PlaneGeometry(1, 1);

  constructor(
    scene: THREE.Scene,
    renderer: THREE.WebGLRenderer,
    camera: THREE.PerspectiveCamera,
    dustSprite?: THREE.Texture,
    private readonly slashTexture?: THREE.Texture
  ) {
    this.scene = scene;
    this.renderer = renderer;
    this.camera = camera;
    this.cutChips = new CutChips(scene);
    this.castLight = new THREE.Sprite(new THREE.SpriteMaterial({
      map: dustSprite ?? null, color: 0xffd2c1, depthWrite: false, transparent: true,
      opacity: 0.65, blending: THREE.AdditiveBlending,
    }));
    this.castLight.scale.setScalar(0.27);
    this.castLight.visible = false;
    this.scene.add(this.castLight);

    const maxDust = CONFIG.vfx.maxDustParticles;
    this.dustPositions = new Float32Array(maxDust * 3);
    this.dustColors = new Float32Array(maxDust * 3);
    for (let i = 0; i < maxDust; i++) {
      this.dustPool.push({
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        age: 0,
        maxAge: 0.5,
        gravityScale: 1,
        drag: 2.8,
        worldTime: false,
      });
      this.dustPositions[i * 3 + 1] = -999;
      this.dustColors[i * 3] = 0.9;
      this.dustColors[i * 3 + 1] = 0.85;
      this.dustColors[i * 3 + 2] = 0.75;
    }

    this.dustGeometry = new THREE.BufferGeometry();
    this.dustGeometry.setAttribute(
      'position',
      new THREE.BufferAttribute(this.dustPositions, 3)
    );
    this.dustGeometry.setAttribute('color', new THREE.BufferAttribute(this.dustColors, 3));

    const dustMat = new THREE.PointsMaterial({
      size: dustSprite ? 0.3 : 0.13,
      map: dustSprite ?? null,
      vertexColors: true,
      transparent: true,
      opacity: 0.88,
      alphaTest: dustSprite ? 0.05 : 0,
      depthWrite: false,
      sizeAttenuation: true,
    });
    this.dustPoints = new THREE.Points(this.dustGeometry, dustMat);
    this.dustPoints.frustumCulled = false;
    this.scene.add(this.dustPoints);

    // Subtle supernatural motes visible around camera during Focus Mode
    this.focusMotePositions = new Float32Array(this.focusMoteCount * 3);
    this.focusMotePhase = new Float32Array(this.focusMoteCount);
    for (let i = 0; i < this.focusMoteCount; i++) {
      this.focusMotePhase[i] = Math.random() * Math.PI * 2;
      this.focusMotePositions[i * 3 + 1] = -999;
    }
    this.focusMotesGeom = new THREE.BufferGeometry();
    this.focusMotesGeom.setAttribute(
      'position',
      new THREE.BufferAttribute(this.focusMotePositions, 3)
    );
    this.focusMotesMat = new THREE.PointsMaterial({
      color: 0xff3b58,
      size: 0.085,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      sizeAttenuation: true,
    });
    this.focusMotesPoints = new THREE.Points(this.focusMotesGeom, this.focusMotesMat);
    this.focusMotesPoints.frustumCulled = false;
    this.scene.add(this.focusMotesPoints);

    this.buildViewmodel();
    this.rebuildComposer(window.innerWidth, window.innerHeight);
  }

  private getEffectivePixelRatio(): number {
    const nativeDpr = window.devicePixelRatio || 1;
    return Math.max(0.5, Math.min(nativeDpr, this.pixelRatioCap) * this.renderScale);
  }

  private rebuildComposer(w: number, h: number): void {
    const safeW = Math.max(1, w);
    const safeH = Math.max(1, h);
    const pr = this.getEffectivePixelRatio();

    if (this.renderTarget) {
      this.renderTarget.dispose();
    }
    this.renderTarget = new THREE.WebGLRenderTarget(
      Math.max(1, Math.floor(safeW * pr)),
      Math.max(1, Math.floor(safeH * pr)),
      {
        type: THREE.HalfFloatType,
        samples: this.msaaSamples,
      }
    );

    this.composer = new EffectComposer(this.renderer, this.renderTarget);
    this.composer.setPixelRatio(pr);
    this.composer.setSize(safeW, safeH);

    const renderPass = new RenderPass(this.scene, this.camera);
    this.composer.addPass(renderPass);

    this.vmPass = new ViewmodelOverlayPass(this.viewmodelScene, this.viewmodelCamera);
    this.composer.addPass(this.vmPass);

    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(safeW, safeH), 0.14, 0.22, 0.94);
    this.composer.addPass(this.bloomPass);

    this.distortGradePass = new ShaderPass(DISTORTION_GRADE_SHADER);
    this.distortGradePass.uniforms.uAspect.value = safeW / safeH;
    this.composer.addPass(this.distortGradePass);

    const outputPass = new OutputPass();
    this.composer.addPass(outputPass);
  }

  public applyQuality(preset: QualityPreset, renderScaleOverride?: number): void {
    this.qualityPreset = preset;
    const cfg = QUALITY_PRESETS[preset];
    this.pixelRatioCap = cfg.pixelRatioCap;
    this.dustDensity = cfg.dustDensity;
    this.renderScale = renderScaleOverride ?? cfg.renderScale;

    const samplesChanged = this.msaaSamples !== cfg.msaaSamples;
    this.msaaSamples = cfg.msaaSamples;

    const w = window.innerWidth;
    const h = window.innerHeight;
    if (samplesChanged) {
      this.rebuildComposer(w, h);
    } else {
      this.onResize(w, h);
    }
  }

  public setViewmodelVisible(visible: boolean): void {
    this.vmPass.showViewmodel = visible;
  }

  public setFocusOrigin(origin?: THREE.Vector3): void {
    this.castLight.visible = !!origin && !this.reducedEffects;
    if (origin) this.castLight.position.copy(origin);
  }

  private viewmodelColors!: Record<'sleeve' | 'cuff' | 'glove' | 'skin', THREE.MeshStandardMaterial>;
  private wristClasp!: THREE.Group;

  public setCharacter(id: CharacterId): void {
    const outfit = CHARACTERS[id];
    for (const key of ['sleeve', 'cuff', 'glove', 'skin'] as const) this.viewmodelColors[key].color.setHex(outfit[key]);
    this.wristClasp.visible = id === 'mage';
    this.viewmodelColors.cuff.metalness = id === 'mage' ? 0.78 : 0.10;
  }

  private buildViewmodel(): void {
    const hemi = new THREE.HemisphereLight(0xaad5ff, 0x7e8a6b, 1.35);
    this.viewmodelScene.add(hemi);
    const sun = new THREE.DirectionalLight(0xfff4dd, 2.2);
    sun.position.set(2.0, 3.0, 2.0);
    this.viewmodelScene.add(sun);
    const rim = new THREE.DirectionalLight(0x8ec3f2, 0.85);
    rim.position.set(-1.5, 1.0, -1.0);
    this.viewmodelScene.add(rim);

    // Matched directly to KayKit Mage navy robe, gold trim, leather glove, and stylized skin
    const sleeveMat = new THREE.MeshStandardMaterial({ color: 0x223859, roughness: 0.78, metalness: 0.05 });
    const goldCuffMat = new THREE.MeshStandardMaterial({ color: 0xc8a36e, roughness: 0.32, metalness: 0.78 });
    const gloveMat = new THREE.MeshStandardMaterial({ color: 0x2a4569, roughness: 0.56, metalness: 0.14 });
    const skinMat = new THREE.MeshStandardMaterial({ color: 0xe6c3a8, roughness: 0.68, metalness: 0.02 });
    this.viewmodelColors = { sleeve: sleeveMat, cuff: goldCuffMat, glove: gloveMat, skin: skinMat };
    const sigilMat = new THREE.MeshStandardMaterial({
      color: 0x8ae8f2,
      emissive: 0x52c4df,
      emissiveIntensity: 0.65,
      roughness: 0.2,
    });

    // Tapered Mage robe sleeve
    const forearm = new THREE.Mesh(new THREE.CylinderGeometry(0.044, 0.056, 0.34, 12), sleeveMat);
    forearm.rotation.x = Math.PI * 0.5;
    forearm.position.set(0, 0, 0.17);
    this.handRoot.add(forearm);

    // Ornate gold wrist cuff
    const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.049, 0.032, 12), goldCuffMat);
    cuff.rotation.x = Math.PI * 0.5;
    cuff.position.set(0, 0, -0.004);
    this.handRoot.add(cuff);

    // Sculpted palm (capsule-rounded look)
    const palm = new THREE.Mesh(new THREE.CapsuleGeometry(0.036, 0.048, 6, 10), gloveMat);
    palm.rotation.x = Math.PI * 0.5;
    palm.scale.set(1.12, 1.0, 0.48);
    palm.position.set(0, 0.004, -0.068);
    this.handRoot.add(palm);

    const claspFrame = new THREE.Mesh(new THREE.OctahedronGeometry(0.017, 0), goldCuffMat);
    claspFrame.scale.set(1.15, 0.35, 1.15);
    claspFrame.position.set(0, 0.023, -0.072);

    const claspGem = new THREE.Mesh(new THREE.OctahedronGeometry(0.01, 0), sigilMat);
    claspGem.scale.set(1.0, 0.45, 1.0);
    claspGem.position.set(0, 0.025, -0.072);
    this.wristClasp = new THREE.Group();
    this.wristClasp.add(claspFrame, claspGem);
    this.handRoot.add(this.wristClasp);

    this.fingerGroup.position.set(0, 0.005, -0.112);
    this.handRoot.add(this.fingerGroup);

    const addArticulatedFinger = (
      x: number,
      y: number,
      len1: number,
      len2: number,
      radius: number,
      curlAngle: number
    ) => {
      const fRoot = new THREE.Group();
      fRoot.position.set(x, y, 0);
      fRoot.rotation.x = curlAngle;

      const prox = new THREE.Mesh(new THREE.CapsuleGeometry(radius, len1 * 0.65, 4, 8), gloveMat);
      prox.rotation.x = Math.PI * 0.5;
      prox.position.set(0, 0, -len1 * 0.5);
      fRoot.add(prox);

      const distGroup = new THREE.Group();
      distGroup.position.set(0, 0, -len1);
      distGroup.rotation.x = curlAngle * 0.85;
      const dist = new THREE.Mesh(new THREE.CapsuleGeometry(radius * 0.86, len2 * 0.62, 4, 8), skinMat);
      dist.rotation.x = Math.PI * 0.5;
      dist.position.set(0, 0, -len2 * 0.5);
      distGroup.add(dist);

      fRoot.add(distGroup);
      this.fingerGroup.add(fRoot);
    };

    // Index & middle poised forward in crisp sorcerer gesture; ring & pinky curled naturally
    addArticulatedFinger(-0.021, 0.006, 0.044, 0.036, 0.009, -0.04);
    addArticulatedFinger(0.001, 0.008, 0.048, 0.038, 0.009, -0.02);
    addArticulatedFinger(0.021, 0.002, 0.036, 0.028, 0.0085, -0.82);
    addArticulatedFinger(0.037, -0.003, 0.03, 0.024, 0.0075, -0.92);

    const thumbGroup = new THREE.Group();
    thumbGroup.position.set(-0.04, -0.002, 0.028);
    thumbGroup.rotation.set(-0.18, 0.45, 0.22);
    const thumbSeg = new THREE.Mesh(new THREE.CapsuleGeometry(0.009, 0.036, 4, 8), skinMat);
    thumbSeg.rotation.x = Math.PI * 0.5;
    thumbSeg.position.set(0, 0, -0.024);
    thumbGroup.add(thumbSeg);
    this.fingerGroup.add(thumbGroup);

    // Subtle cursed-energy fingertip ring that activates in Focus Mode
    this.focusSigilMat = new THREE.MeshBasicMaterial({
      color: 0xffc7be,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.focusSigilMesh = new THREE.Mesh(
      new THREE.RingGeometry(0.022, 0.029, 24),
      this.focusSigilMat
    );
    this.focusSigilMesh.position.set(-0.01, 0.012, -0.102);
    this.fingerGroup.add(this.focusSigilMesh);

    this.handRoot.position.set(0.32, -0.31, -0.52);
    this.handRoot.rotation.set(0.16, 0.28, -0.1);
    this.viewmodelScene.add(this.handRoot);
  }

  public onResize(w: number, h: number): void {
    const safeW = Math.max(1, w);
    const safeH = Math.max(1, h);
    const aspect = safeW / safeH;
    this.viewmodelCamera.aspect = aspect;
    this.viewmodelCamera.updateProjectionMatrix();

    const pr = this.getEffectivePixelRatio();
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(safeW, safeH);
    this.composer.setPixelRatio(pr);
    this.composer.setSize(safeW, safeH);
    this.bloomPass.setSize(safeW, safeH);
    this.distortGradePass.uniforms.uAspect.value = aspect;
  }

  public setFocusPose(inFocus: boolean): void {
    if (inFocus) {
      this.handAction = 'focus';
    } else if (this.handAction === 'focus') {
      this.handAction = 'idle';
    }
  }

  public triggerHandRelease(kind: 'quick' | 'focus', slashAngleRad = 0): void {
    this.handAction = kind === 'quick' ? 'quick' : 'release';
    this.handReleaseAge = 0;
    this.handSlashAngle = slashAngleRad;
  }

  public setTeleportHandAim(aiming: boolean, isAir = false): void {
    this.handTeleportIsAir = isAir;
    if (aiming) {
      if (this.handAction !== 'teleport_snap') {
        this.handAction = 'teleport_aim';
      }
    } else if (this.handAction === 'teleport_aim') {
      this.handAction = 'idle';
    }
  }

  public triggerTeleportEffect(intensity = 1.0, reducedFlashes = false): void {
    if (!this.reducedEffects && !reducedFlashes) {
      this.teleportPulse = Math.max(this.teleportPulse, THREE.MathUtils.clamp(intensity, 0.2, 1.0));
    }
    this.handAction = 'teleport_snap';
    this.handReleaseAge = 0;
  }

  public setSwapHandAim(aiming: boolean): void {
    if (aiming) {
      if (this.handAction !== 'swap_snap') {
        this.handAction = 'swap_aim';
      }
    } else if (this.handAction === 'swap_aim') {
      this.handAction = 'idle';
    }
  }

  public triggerSwapEffect(isRemote: boolean, intensity = 0.75, reducedFlashes = false): void {
    if (!isRemote && !this.reducedEffects && !reducedFlashes && intensity > 0.05) {
      this.teleportPulse = Math.max(this.teleportPulse, THREE.MathUtils.clamp(intensity * 0.7, 0.15, 0.85));
    }
    this.handAction = 'swap_snap';
    this.handReleaseAge = 0;
  }

  public triggerReleaseKick(isFocus = true): void {
    if (this.reducedEffects) return;
    this.fovKick = isFocus ? CONFIG.vfx.releaseFovKick : CONFIG.vfx.releaseFovKick * 0.55;
    this.shakeDuration = isFocus ? 0.095 : 0.065;
    this.shakeTimeLeft = this.shakeDuration;
    this.shakeStrength = isFocus ? 0.003 : 0.0018;
  }

  public setSpatialHandPose(aim: boolean, castAge: number, technique: 'blue' | 'red' | 'purple'): void {
    this.handSpatialColor = { blue: 0x8cc8ff, red: 0xff748f, purple: 0xd09eff }[technique];
    this.handAction = aim ? 'spatial_aim' : castAge < 0.24 ? 'spatial_snap' : 'idle';
    if (this.handAction === 'spatial_snap') this.handReleaseAge = castAge;
  }

  public triggerCollapseImpulse(): void {
    if (this.reducedEffects) return;
    this.shakeDuration = 0.22;
    this.shakeTimeLeft = this.shakeDuration;
    this.shakeStrength = Math.max(this.shakeStrength, 0.0048);
  }

  public triggerFlightPressure(impact: number): void {
    if (this.reducedEffects) return;
    if (impact === 0) {
      this.flightPressure = 1;
    } else {
      this.shakeDuration = 0.13;
      this.shakeTimeLeft = this.shakeDuration;
      this.shakeStrength = impact * 0.0035;
    }
  }

  public spawnFlightImpact(cue: ImpactCue): void {
    if (this.reducedEffects) return;
    const { position, direction, normal, kind, strength, outcome } = cue;
    const broken = outcome === 'fracture';
    const tangent = new THREE.Vector3().crossVectors(normal, THREE.Object3D.DEFAULT_UP);
    if (tangent.lengthSq() < 0.02) tangent.crossVectors(normal, new THREE.Vector3(1, 0, 0));
    tangent.normalize();
    const across = new THREE.Vector3().crossVectors(normal, tangent).normalize();
    const dustColor = kind === 'wood' ? [0.78, 0.64, 0.46] : kind === 'metal' ? [0.71, 0.71, 0.67] : [0.86, 0.80, 0.70];
    const burstCount = Math.round((broken ? 7 + strength * 18 : 2 + strength * 7) * this.dustDensity);
    let spawned = 0;
    for (let i = 0; i < this.dustPool.length && spawned < burstCount; i++) {
      const p = this.dustPool[i];
      if (p.active) continue;
      const x = Math.random() - 0.5;
      const y = Math.random() - 0.5;
      p.pos.copy(position).addScaledVector(normal, 0.06)
        .addScaledVector(tangent, x * strength * 0.8).addScaledVector(across, y * strength * 0.8);
      p.vel.copy(normal).multiplyScalar((0.7 + Math.random() * 2.6) * (0.4 + strength))
        .addScaledVector(tangent, x * (2 + 5.5 * strength)).addScaledVector(across, y * (2 + 4 * strength));
      if (broken) p.vel.addScaledVector(direction, (Math.random() - 0.18) * strength * 4.8);
      p.age = 0;
      p.maxAge = 0.26 + Math.random() * (0.26 + strength * 0.18);
      p.gravityScale = 0.46;
      p.drag = 3.4;
      p.worldTime = true;
      p.active = true;
      for (let channel = 0; channel < 3; channel++) {
        this.dustColors[i * 3 + channel] = dustColor[channel] * (0.86 + Math.random() * 0.14);
      }
      spawned++;
    }
    if (spawned) this.dustGeometry.attributes.color.needsUpdate = true;
    if ((broken || kind === 'metal' && strength > 0.40) && this.qualityPreset !== 'low') {
      const r = 0.14 + strength * 0.31;
      const marks = [
        position.clone().addScaledVector(tangent, -r), position.clone().addScaledVector(tangent, r),
        position.clone().addScaledVector(across, -r), position.clone().addScaledVector(across, r),
      ];
      this.cutChips.emit(marks, normal, direction, kind, this.dustDensity * (broken ? 1.10 : 0.52));
    }
    if (strength > 0.49) {
      this.spawnImpactDistortion(position, tangent, 0.45 + strength * 0.31);
      if (cue.source !== 'debris') {
        const local = normal.clone().applyQuaternion(this.camera.quaternion.clone().invert());
        this.flightJolt.set(strength * (local.y * 0.004 - 0.0022), -local.x * strength * 0.004);
      }
    }
  }

  public spawnDistortionWave(
    ax: number,
    ay: number,
    bx: number,
    by: number,
    strength = 1.0,
    durationMs = 175
  ): void {
    if (this.reducedEffects || QUALITY_PRESETS[this.qualityPreset].postLevel === 'minimal') return;
    if (this.distortionWaves.length >= 5) {
      this.distortionWaves.shift();
    }
    this.distortionWaves.push({
      ax,
      ay,
      bx,
      by,
      ageMs: 0,
      durationMs,
      strength,
    });
  }

  public spawnSlashRibbon(
    origin: THREE.Vector3,
    rayA: THREE.Vector3,
    rayB: THREE.Vector3,
    worldNormal: THREE.Vector3,
    maxRange: number
  ): (distance: number, remainder: number) => void {
    const vertCount = (this.arcSegments + 1) * 2;
    const positions = new Float32Array(vertCount * 3);
    const uvs = new Float32Array(vertCount * 2);
    const indices: number[] = [];

    for (let i = 0; i <= this.arcSegments; i++) {
      const u = i / this.arcSegments;
      uvs[i * 4] = u;
      uvs[i * 4 + 1] = 1.0;
      uvs[i * 4 + 2] = u;
      uvs[i * 4 + 3] = 0.0;
      if (i < this.arcSegments) {
        const a = i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        indices.push(a, b, c, b, d, c);
      }
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geom.setIndex(indices);

    const material = new THREE.ShaderMaterial({
      uniforms: {
        uOpacity: { value: 1.0 },
        uProgress: { value: 0.0 },
        uSeed: { value: Math.random() * 100 },
        uSlashTexture: { value: this.slashTexture ?? null },
      },
      vertexShader: SLASH_RIBBON_VERT,
      fragmentShader: SLASH_RIBBON_FRAG,
      transparent: true,
      blending: THREE.NormalBlending,
      depthTest: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    const mesh = new THREE.Mesh(geom, material);
    mesh.frustumCulled = false;
    this.scene.add(mesh);

    const ribbon: ActiveRibbon = {
      origin: origin.clone(),
      dirA: rayA.clone().normalize(),
      dirB: rayB.clone().normalize(),
      normal: worldNormal.clone().normalize(),
      maxRange,
      distance: 0,
      tailMs: 0,
      freshTail: false,
      mesh,
      material,
    };
    this.ribbons.push(ribbon);
    return (distance, remainder) => {
      ribbon.distance = distance;
      if (distance >= maxRange) {
        ribbon.freshTail = true;
        ribbon.tailMs = remainder * 1000;
      }
    };
  }

  public spawnCutSeamAndDust(
    capPoints: THREE.Vector3[],
    seamSegments: THREE.Vector3[],
    worldNormal: THREE.Vector3,
    slashDir: THREE.Vector3,
    kind: PropMaterialKind = 'concrete',
    centerPos?: THREE.Vector3
  ): void {
    if (seamSegments.length >= 2) {
      const geom = new THREE.BufferGeometry().setFromPoints(seamSegments);
      const mat = new THREE.LineBasicMaterial({
        color: kind === 'metal' ? 0xffefd5 : kind === 'wood' ? 0xffc8a8 : 0xff6b7f,
        transparent: true,
        opacity: 0.92,
        depthWrite: false,
      });
      const line = new THREE.LineSegments(geom, mat);
      this.scene.add(line);
      this.seams.push({ obj: line, mat, ageMs: 0, durationMs: 175 });
    }

    // Localized cut-plane spatial glint + screen-space micro-distortion pulse
    if (centerPos && !this.reducedEffects) {
      this.spawnPlaneGlint(centerPos, worldNormal, slashDir, capPoints);
      this.spawnImpactDistortion(centerPos, slashDir);
    }

    if (!this.reducedEffects && capPoints.length > 0) {
      this.emitDirectionalDust(capPoints, worldNormal, slashDir, kind);
    }
    if (!this.reducedEffects && seamSegments.length >= 2 && this.qualityPreset !== 'low') {
      this.cutChips.emit(seamSegments, worldNormal, slashDir, kind, this.dustDensity);
    }
  }

  private spawnPlaneGlint(
    centerPos: THREE.Vector3,
    worldNormal: THREE.Vector3,
    slashDir: THREE.Vector3,
    capPoints: THREE.Vector3[]
  ): void {
    let radius = 0.95;
    if (capPoints.length >= 2) {
      let maxD = 0;
      for (const p of capPoints) {
        const d = p.distanceTo(centerPos);
        if (d > maxD) maxD = d;
      }
      radius = THREE.MathUtils.clamp(maxD * 1.45, 0.65, 2.8);
    }

    const mat = new THREE.ShaderMaterial({
      uniforms: { uLife: { value: 1.0 } },
      vertexShader: PLANE_GLINT_VERT,
      fragmentShader: PLANE_GLINT_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(EffectsManager.planeGlintGeom, mat);
    mesh.position.copy(centerPos);

    // Orient quad so its local Z aligns with worldNormal and local X aligns with slashDir
    const xAxis = slashDir.clone().normalize();
    const zAxis = worldNormal.clone().normalize();
    if (Math.abs(xAxis.dot(zAxis)) > 0.96) {
      xAxis.set(1, 0, 0);
    }
    const yAxis = new THREE.Vector3().crossVectors(zAxis, xAxis).normalize();
    xAxis.crossVectors(yAxis, zAxis).normalize();
    const rotMat = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis);
    mesh.quaternion.setFromRotationMatrix(rotMat);
    mesh.scale.set(radius * 2, radius * 2, 1);

    this.scene.add(mesh);
    this.planeGlints.push({ mesh, mat, ageMs: 0, durationMs: 145 });
  }

  public spawnImpactDistortion(centerPos: THREE.Vector3, slashDir: THREE.Vector3, strength = 0.85, durationMs = 140): void {
    const p1 = centerPos.clone().addScaledVector(slashDir, -0.9).project(this.camera);
    const p2 = centerPos.clone().addScaledVector(slashDir, 0.9).project(this.camera);
    if (p1.z > 1 && p2.z > 1) return;
    this.spawnDistortionWave(
      p1.x * 0.5 + 0.5,
      p1.y * 0.5 + 0.5,
      p2.x * 0.5 + 0.5,
      p2.y * 0.5 + 0.5,
      strength,
      durationMs
    );
  }

  public spawnLandingDust(pos: THREE.Vector3, volume: number, kind: PropMaterialKind): void {
    if (this.reducedEffects || volume < 0.06) return;
    const count = Math.min(10, Math.max(3, Math.round(volume * 14 * this.dustDensity)));
    let spawned = 0;

    for (let i = 0; i < this.dustPool.length && spawned < count; i++) {
      const p = this.dustPool[i];
      if (p.active) continue;
      const angle = Math.random() * Math.PI * 2;
      const spd = 0.6 + Math.random() * 1.4;
      p.pos.set(
        pos.x + Math.cos(angle) * 0.2,
        pos.y + 0.08,
        pos.z + Math.sin(angle) * 0.2
      );
      p.vel.set(Math.cos(angle) * spd, 0.4 + Math.random() * 0.8, Math.sin(angle) * spd);
      p.age = 0;
      p.maxAge = 0.35 + Math.random() * 0.35;
      p.gravityScale = 0.55;
      p.drag = 3.2;
      p.worldTime = false;
      p.active = true;

      if (kind === 'wood') {
        this.dustColors[i * 3] = 0.72;
        this.dustColors[i * 3 + 1] = 0.62;
        this.dustColors[i * 3 + 2] = 0.48;
      } else {
        this.dustColors[i * 3] = 0.86;
        this.dustColors[i * 3 + 1] = 0.82;
        this.dustColors[i * 3 + 2] = 0.74;
      }
      spawned++;
    }
    if (spawned > 0) this.dustGeometry.attributes.color.needsUpdate = true;
  }

  public spawnSpeedFootDust(
    pos: THREE.Vector3,
    moveDir: THREE.Vector3,
    strength: number,
    surface: PropMaterialKind | 'water' | 'grass' = 'grass'
  ): void {
    if (this.reducedEffects || strength < 0.08) return;
    const isWater = surface === 'water';
    const count = Math.min(12, Math.max(2, Math.round((isWater ? 8 : 5) * strength * this.dustDensity)));
    const back = moveDir.clone().normalize().negate();
    let spawned = 0;

    for (let i = 0; i < this.dustPool.length && spawned < count; i++) {
      const p = this.dustPool[i];
      if (p.active) continue;
      const spread = (Math.random() - 0.5) * 0.45;
      p.pos.set(pos.x + spread, pos.y + 0.09, pos.z + (Math.random() - 0.5) * 0.45);
      p.vel
        .copy(back)
        .multiplyScalar(1.2 + strength * 4.5 * Math.random())
        .add(new THREE.Vector3((Math.random() - 0.5) * 1.4, (isWater ? 1.8 : 0.6) + Math.random() * (isWater ? 2.4 : 1.1) * strength, (Math.random() - 0.5) * 1.4));
      p.age = 0;
      p.maxAge = isWater ? 0.24 + Math.random() * 0.2 : 0.26 + Math.random() * 0.24;
      p.gravityScale = isWater ? 1.85 : 0.42;
      p.drag = isWater ? 1.9 : 3.2;
      p.worldTime = false;
      p.active = true;

      if (isWater) {
        this.dustColors[i * 3] = 0.86;
        this.dustColors[i * 3 + 1] = 0.96;
        this.dustColors[i * 3 + 2] = 0.99;
      } else if (surface === 'wood') {
        this.dustColors[i * 3] = 0.76;
        this.dustColors[i * 3 + 1] = 0.62;
        this.dustColors[i * 3 + 2] = 0.44;
      } else if (surface === 'grass') {
        this.dustColors[i * 3] = 0.76;
        this.dustColors[i * 3 + 1] = 0.72;
        this.dustColors[i * 3 + 2] = 0.56;
      } else {
        this.dustColors[i * 3] = 0.86;
        this.dustColors[i * 3 + 1] = 0.82;
        this.dustColors[i * 3 + 2] = 0.74;
      }
      spawned++;
    }
    if (spawned > 0) this.dustGeometry.attributes.color.needsUpdate = true;
  }

  public spawnPartialMark(points: THREE.Vector3[]): void {
    if (points.length < 2) return;
    const geom = new THREE.BufferGeometry().setFromPoints(points.slice(0, 2));
    const mat = new THREE.LineBasicMaterial({
      color: CONFIG.palette.goldTrim,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });
    const line = new THREE.Line(geom, mat);
    this.scene.add(line);
    this.seams.push({ obj: line, mat, ageMs: 0, durationMs: 180 });
  }

  private emitDirectionalDust(
    points: THREE.Vector3[],
    worldNormal: THREE.Vector3,
    slashDir: THREE.Vector3,
    kind: PropMaterialKind
  ): void {
    const rawCount = Math.min(28, Math.max(8, points.length * 3));
    const count = Math.max(4, Math.round(rawCount * this.dustDensity));
    let spawned = 0;

    for (let i = 0; i < this.dustPool.length && spawned < count; i++) {
      const p = this.dustPool[i];
      if (p.active) continue;

      const idx = Math.floor(Math.random() * points.length);
      p.pos.copy(points[idx]);

      const sign = Math.random() < 0.5 ? 1 : -1;
      const speedScale = kind === 'metal' ? 2.15 : kind === 'wood' ? 1.25 : 1.05;
      p.vel
        .copy(slashDir)
        .multiplyScalar((1.4 + Math.random() * 2.1) * speedScale)
        .addScaledVector(worldNormal, sign * (0.45 + Math.random() * 0.95))
        .add(
          new THREE.Vector3(
            (Math.random() - 0.5) * 0.9,
            0.3 + Math.random() * 0.75,
            (Math.random() - 0.5) * 0.9
          )
        );

      p.age = 0;
      p.maxAge =
        kind === 'metal'
          ? 0.2 + Math.random() * 0.22
          : kind === 'wood'
            ? 0.34 + Math.random() * 0.42
            : 0.4 + Math.random() * 0.5;
      p.gravityScale = kind === 'metal' ? 1.8 : kind === 'wood' ? 1.15 : 0.9;
      p.drag = kind === 'metal' ? 1.8 : 2.8;
      p.active = true;

      if (kind === 'wood') {
        // Pale splinters & sawdust
        this.dustColors[i * 3] = 0.85 + Math.random() * 0.12;
        this.dustColors[i * 3 + 1] = 0.67 + Math.random() * 0.12;
        this.dustColors[i * 3 + 2] = 0.42 + Math.random() * 0.08;
      } else if (kind === 'metal') {
        // Hot severing sparks (white-gold & crimson blade flare)
        const redSpark = Math.random() < 0.34;
        this.dustColors[i * 3] = 1.0;
        this.dustColors[i * 3 + 1] = redSpark ? 0.32 + Math.random() * 0.16 : 0.86 + Math.random() * 0.12;
        this.dustColors[i * 3 + 2] = redSpark ? 0.38 : 0.5 + Math.random() * 0.35;
      } else {
        // Limestone chips with brief severing crimson spark accent
        const ember = Math.random() < 0.16;
        this.dustColors[i * 3] = ember ? 1.0 : 0.92;
        this.dustColors[i * 3 + 1] = ember ? 0.28 : 0.87;
        this.dustColors[i * 3 + 2] = ember ? 0.34 : 0.76;
      }

      spawned++;
    }
    this.dustGeometry.attributes.color.needsUpdate = true;
  }

  private updateRibbonGeometry(ribbon: ActiveRibbon, leadR: number, trailR: number): void {
    const attr = ribbon.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const arr = attr.array as Float32Array;
    const dir = new THREE.Vector3();
    const pLead = new THREE.Vector3();
    const pTrail = new THREE.Vector3();
    const bladeDepth = Math.max(0.4, leadR - trailR);

    for (let i = 0; i <= this.arcSegments; i++) {
      const u = i / this.arcSegments;
      const taper = Math.sin(u * Math.PI);
      const sharpTaper = Math.pow(taper, 0.72);
      // Forward crescent bow at center, tapering cleanly to needle points at tips
      const rLead = Math.max(0, leadR - (1.0 - sharpTaper) * Math.min(0.62, bladeDepth * 0.31));
      const rTrail = Math.max(0, rLead - bladeDepth * sharpTaper);

      dir.lerpVectors(ribbon.dirA, ribbon.dirB, u).normalize();

      pLead
        .copy(ribbon.origin)
        .addScaledVector(dir, rLead)
        .addScaledVector(ribbon.normal, 0.012 * sharpTaper);
      pTrail
        .copy(ribbon.origin)
        .addScaledVector(dir, Math.max(0.1, rTrail))
        .addScaledVector(ribbon.normal, -0.012 * sharpTaper);

      const base = i * 6;
      arr[base] = pLead.x;
      arr[base + 1] = pLead.y;
      arr[base + 2] = pLead.z;
      arr[base + 3] = pTrail.x;
      arr[base + 4] = pTrail.y;
      arr[base + 5] = pTrail.z;
    }
    attr.needsUpdate = true;
  }

  public update(
    realDt: number,
    camera: THREE.PerspectiveCamera,
    inFocus: boolean,
    flightFov = 0,
    perceptionAmount = 0,
    perceptionPulse = 0,
    worldDt = realDt,
    timeGrade?: { stopped: boolean; rewinding: boolean }
  ): { shakePitch: number; shakeYaw: number } {
    const dtMs = realDt * 1000;
    this.cutChips.update(worldDt);

    const targetFov = this.baseFov + (this.reducedEffects ? 0 : flightFov);
    const lerpRate = 1 - Math.exp(-realDt * 18);
    this.currentFov = THREE.MathUtils.lerp(this.currentFov, targetFov, lerpRate);
    this.fovKick = Math.max(0, this.fovKick - realDt * (CONFIG.vfx.releaseFovKick / 0.12));
    camera.fov = this.currentFov + this.fovKick;
    camera.updateProjectionMatrix();

    const postCfg = QUALITY_PRESETS[this.qualityPreset].postLevel;
    this.focusBlend = THREE.MathUtils.lerp(this.focusBlend, inFocus ? 1 : 0, lerpRate);
    this.distortGradePass.uniforms.uFocusAmount.value = this.focusBlend;
    this.distortGradePass.uniforms.uPerceptionAmount.value = perceptionAmount;
    this.distortGradePass.uniforms.uPerceptionPulse.value = perceptionPulse;
    const tsTarget = timeGrade?.stopped ? 1 : 0;
    const rwTarget = timeGrade?.rewinding ? 1 : 0;
    this.distortGradePass.uniforms.uTimeStopAmount.value = THREE.MathUtils.lerp(
      this.distortGradePass.uniforms.uTimeStopAmount.value, tsTarget, lerpRate
    );
    this.distortGradePass.uniforms.uRewindAmount.value = THREE.MathUtils.lerp(
      this.distortGradePass.uniforms.uRewindAmount.value, rwTarget, lerpRate
    );
    this.teleportPulse = Math.max(0, this.teleportPulse - realDt / 0.095);
    this.distortGradePass.uniforms.uTeleportPulse.value =
      this.reducedEffects || postCfg === 'minimal' ? 0 : this.teleportPulse;
    this.flightPressure = Math.max(0, this.flightPressure - realDt / 0.36);
    this.distortGradePass.uniforms.uFlightPressure.value = this.flightPressure;
    this.bloomPass.enabled = !this.reducedEffects && postCfg !== 'minimal' && this.bloomIntensity > 0.02;
    this.bloomPass.strength = 0.14 * this.bloomIntensity;
    this.distortGradePass.uniforms.uDistortStrength.value =
      this.reducedEffects || postCfg === 'minimal' ? 0 : this.cameraMotion > 0 ? 1 : 0.45;

    // Update subtle Focus cursed-energy motes in peripheral space around camera
    if (this.focusBlend > 0.03 && !this.reducedEffects) {
      this.focusMotesMat.opacity = this.focusBlend * 0.55;
      const forward = new THREE.Vector3();
      camera.getWorldDirection(forward);
      const right = new THREE.Vector3().crossVectors(forward, camera.up).normalize();
      const up = new THREE.Vector3().crossVectors(right, forward).normalize();

      for (let i = 0; i < this.focusMoteCount; i++) {
        this.focusMotePhase[i] += realDt * (1.2 + (i % 5) * 0.25);
        const ph = this.focusMotePhase[i];
        const ang = (i / this.focusMoteCount) * Math.PI * 2 + ph * 0.25;
        const rad = 1.45 + (i % 4) * 0.45;
        const dist = 2.2 + ((i * 0.37) % 2.4);
        const wx =
          camera.position.x +
          forward.x * dist +
          right.x * Math.cos(ang) * rad +
          up.x * (Math.sin(ang) * rad * 0.75 + Math.sin(ph * 1.4) * 0.15);
        const wy =
          camera.position.y +
          forward.y * dist +
          right.y * Math.cos(ang) * rad +
          up.y * (Math.sin(ang) * rad * 0.75 + Math.sin(ph * 1.4) * 0.15);
        const wz =
          camera.position.z +
          forward.z * dist +
          right.z * Math.cos(ang) * rad +
          up.z * (Math.sin(ang) * rad * 0.75 + Math.sin(ph * 1.4) * 0.15);
        this.focusMotePositions[i * 3] = wx;
        this.focusMotePositions[i * 3 + 1] = wy;
        this.focusMotePositions[i * 3 + 2] = wz;
      }
      this.focusMotesGeom.attributes.position.needsUpdate = true;
    } else {
      this.focusMotesMat.opacity = 0;
    }

    this.flightJolt.multiplyScalar(Math.exp(-realDt * 21));
    const motionScale = this.reducedEffects ? 0 : this.cameraMotion;
    let shakePitch = this.flightJolt.x * motionScale;
    let shakeYaw = this.flightJolt.y * motionScale;
    if (this.shakeTimeLeft > 0) {
      this.shakeTimeLeft = Math.max(0, this.shakeTimeLeft - realDt);
      const decay = this.shakeTimeLeft / this.shakeDuration;
      const amp = this.shakeStrength * decay * motionScale;
      shakePitch += (Math.random() - 0.5) * 2 * amp;
      shakeYaw += (Math.random() - 0.5) * 2 * amp;
    }

    if (this.vmPass.showViewmodel) {
      this.idleBob += realDt * 2.1;
      const targetHandFocus = inFocus
        ? 1
        : this.handAction === 'teleport_aim' || this.handAction === 'swap_aim' || this.handAction === 'spatial_aim'
          ? 0.65
          : 0;
      this.handFocusBlend = THREE.MathUtils.lerp(
        this.handFocusBlend,
        targetHandFocus,
        1 - Math.exp(-realDt * 18)
      );

      this.focusSigilMat.color.setHex(
        this.handAction === 'teleport_aim' || this.handAction === 'teleport_snap'
          ? (this.handTeleportIsAir ? 0xb6beff : 0xe4deff)
          : this.handAction === 'swap_aim' || this.handAction === 'swap_snap'
            ? 0xf4d898
            : this.handAction === 'spatial_aim' || this.handAction === 'spatial_snap' ? this.handSpatialColor : 0xffc7be
      );
      this.focusSigilMat.opacity =
        this.handFocusBlend *
        (this.handAction === 'teleport_aim' || this.handAction === 'swap_aim' ? 0.52 : 0.72);
      this.focusSigilMesh.rotation.z += realDt * 1.8;
      const sigilScale = 0.85 + Math.sin(this.idleBob * 2.5) * 0.08;
      this.focusSigilMesh.scale.setScalar(sigilScale);

      const relOffsetPos = new THREE.Vector3();
      const relOffsetRot = new THREE.Euler();
      if (this.handAction === 'release' || this.handAction === 'quick') {
        this.handReleaseAge += realDt;
        const dur = this.handAction === 'quick' ? 0.17 : 0.23;
        const t = Math.min(1, this.handReleaseAge / dur);
        const flick = Math.sin(t * Math.PI);
        const dirX = Math.cos(this.handSlashAngle);
        const dirY = Math.sin(this.handSlashAngle);
        relOffsetPos.set(-0.08 * dirX * flick, -0.055 * (0.4 + dirY * 0.5) * flick, -0.085 * flick);
        relOffsetRot.set(-0.46 * flick, 0.36 * dirX * flick, 0.28 * flick);
        if (this.handReleaseAge >= dur) {
          this.handAction = inFocus ? 'focus' : 'idle';
        }
      } else if (this.handAction === 'teleport_snap' || this.handAction === 'swap_snap') {
        this.handReleaseAge += realDt;
        const dur = this.handAction === 'swap_snap' ? 0.125 : 0.14;
        const t = Math.min(1, this.handReleaseAge / dur);
        const pulse = Math.sin(t * Math.PI);
        relOffsetPos.set(-0.04 * pulse, 0.028 * pulse, -0.055 * pulse);
        relOffsetRot.set(0.30 * pulse, 0.15 * pulse, -0.18 * pulse);
        if (this.handReleaseAge >= dur) {
          this.handAction = 'idle';
        }
      } else if (this.handAction === 'spatial_snap') {
        const pulse = Math.sin(Math.min(1, this.handReleaseAge / 0.24) * Math.PI);
        relOffsetPos.set(-0.035 * pulse, 0.045 * pulse, -0.10 * pulse);
        relOffsetRot.set(0.21 * pulse, -0.11 * pulse, -0.18 * pulse);
      }

      const swayX = Math.cos(this.idleBob) * 0.004 * (1 - this.handFocusBlend * 0.7);
      const swayY = Math.sin(this.idleBob * 2) * 0.003 * (1 - this.handFocusBlend * 0.7);

      this.handRoot.position.set(
        0.31 - 0.055 * this.handFocusBlend + swayX + relOffsetPos.x,
        -0.3 + 0.065 * this.handFocusBlend + swayY + relOffsetPos.y,
        -0.51 - 0.04 * this.handFocusBlend + relOffsetPos.z
      );
      this.handRoot.rotation.set(
        0.15 + 0.18 * this.handFocusBlend + relOffsetRot.x,
        0.26 + 0.18 * this.handFocusBlend + relOffsetRot.y,
        -0.1 - 0.22 * this.handFocusBlend + relOffsetRot.z
      );
      this.fingerGroup.rotation.x = -0.05 * this.handFocusBlend;
    }

    for (let i = this.ribbons.length - 1; i >= 0; i--) {
      const r = this.ribbons[i];
      if (r.distance >= r.maxRange && !r.freshTail) r.tailMs += dtMs;
      r.freshTail = false;
      if (r.tailMs >= CONFIG.vfx.slashTailFadeMs) {
        this.scene.remove(r.mesh);
        r.mesh.geometry.dispose();
        r.material.dispose();
        this.ribbons.splice(i, 1);
        continue;
      }

      const leadR = r.distance;
      const trailR = Math.max(0, leadR - (this.reducedEffects ? 0.85 : 1.85));
      this.updateRibbonGeometry(r, leadR, trailR);
      r.material.uniforms.uProgress.value = leadR / r.maxRange;
      r.material.uniforms.uOpacity.value = Math.max(0, 1 - r.tailMs / CONFIG.vfx.slashTailFadeMs);
    }

    for (let i = this.planeGlints.length - 1; i >= 0; i--) {
      const g = this.planeGlints[i];
      g.ageMs += dtMs;
      if (g.ageMs >= g.durationMs) {
        this.scene.remove(g.mesh);
        g.mat.dispose();
        this.planeGlints.splice(i, 1);
        continue;
      }
      g.mat.uniforms.uLife.value = 1 - g.ageMs / g.durationMs;
    }

    const segArr = this.distortGradePass.uniforms.uWaveSegments.value as THREE.Vector4[];
    const lifeArr = this.distortGradePass.uniforms.uWaveLife.value as number[];
    const strArr = this.distortGradePass.uniforms.uWaveStrength.value as number[];
    for (let i = this.distortionWaves.length - 1; i >= 0; i--) {
      const w = this.distortionWaves[i];
      w.ageMs += dtMs;
      if (w.ageMs >= w.durationMs) {
        this.distortionWaves.splice(i, 1);
      }
    }
    for (let i = 0; i < 5; i++) {
      const w = this.distortionWaves[i];
      if (w) {
        segArr[i].set(w.ax, w.ay, w.bx, w.by);
        lifeArr[i] = 1 - w.ageMs / w.durationMs;
        strArr[i] = w.strength;
      } else {
        lifeArr[i] = 0;
        strArr[i] = 0;
      }
    }

    for (let i = this.seams.length - 1; i >= 0; i--) {
      const s = this.seams[i];
      s.ageMs += dtMs;
      const p = s.ageMs / s.durationMs;
      if (p >= 1) {
        this.scene.remove(s.obj);
        s.obj.geometry.dispose();
        s.mat.dispose();
        this.seams.splice(i, 1);
        continue;
      }
      s.mat.opacity = 0.98 * Math.pow(1 - p, 1.45);
    }

    let anyDustUpdated = false;
    for (let i = 0; i < this.dustPool.length; i++) {
      const p = this.dustPool[i];
      if (!p.active) continue;
      const stepDt = p.worldTime ? worldDt : realDt;
      anyDustUpdated = true;
      p.age += stepDt;
      if (p.age >= p.maxAge) {
        p.active = false;
        this.dustPositions[i * 3 + 1] = -999;
        continue;
      }
      p.vel.y -= 2.8 * p.gravityScale * stepDt;
      p.vel.multiplyScalar(Math.exp(-stepDt * p.drag));
      p.pos.addScaledVector(p.vel, stepDt);
      this.dustPositions[i * 3] = p.pos.x;
      this.dustPositions[i * 3 + 1] = p.pos.y;
      this.dustPositions[i * 3 + 2] = p.pos.z;
    }
    if (anyDustUpdated) {
      this.dustGeometry.attributes.position.needsUpdate = true;
    }

    return { shakePitch, shakeYaw };
  }

  public render(): void {
    this.composer.render();
  }

  public clearAll(preserveRibbons = false): void {
    this.flightJolt.set(0, 0);
    this.cutChips.clear();
    this.setFocusOrigin();
    if (!preserveRibbons) {
      for (const r of this.ribbons) {
        this.scene.remove(r.mesh);
        r.mesh.geometry.dispose();
        r.material.dispose();
      }
      this.ribbons = [];
    }

    for (const s of this.seams) {
      this.scene.remove(s.obj);
      s.obj.geometry.dispose();
      s.mat.dispose();
    }
    this.seams = [];

    for (const g of this.planeGlints) {
      this.scene.remove(g.mesh);
      g.mat.dispose();
    }
    this.planeGlints = [];
    this.distortionWaves = [];

    for (let i = 0; i < this.dustPool.length; i++) {
      this.dustPool[i].active = false;
      this.dustPositions[i * 3 + 1] = -999;
    }
    this.dustGeometry.attributes.position.needsUpdate = true;

    this.currentFov = this.baseFov;
    this.fovKick = 0;
    this.focusBlend = 0;
    this.teleportPulse = 0;
    this.flightPressure = 0;
    this.shakeTimeLeft = 0;
    this.handAction = 'idle';
    this.handFocusBlend = 0;
    this.focusMotesMat.opacity = 0;
  }
}
