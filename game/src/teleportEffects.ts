import * as THREE from 'three';
import { cloneCharacterModel, LoadedCharacterAssets } from './assetLoader';
import { SorcererCharacter } from './character';
import { TeleportSettings } from './config';
import { VisualAssembly } from './meshSlicer';
import { RelocationResolution, ResolvedDestination } from './relocation';

const UP = new THREE.Vector3(0, 1, 0);
const MOTE_COUNT = 96;

interface EchoSlot {
  root: THREE.Group;
  pivot: THREE.Group;
  model: THREE.Group;
  material: THREE.ShaderMaterial;
  age: number;
  life: number;
  active: boolean;
}

interface FoldRingSlot {
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  age: number;
  life: number;
  kind: 'depart' | 'arrive';
  isAir: boolean;
  startScale: number;
  endScale: number;
  strength: number;
  active: boolean;
}

interface FoldLensSlot {
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  age: number;
  life: number;
  kind: 'depart' | 'arrive';
  maxScale: number;
  strength: number;
  active: boolean;
}

interface SpatialMote {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  maxAge: number;
}

const SILHOUETTE_VERT = /* glsl */ `
  varying vec3 vNormalWorld;
  varying vec3 vViewDir;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vNormalWorld = normalize(mat3(modelMatrix) * normal);
    vViewDir = normalize(cameraPosition - wp.xyz);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const SILHOUETTE_FRAG = /* glsl */ `
  uniform vec3 uCoreColor;
  uniform vec3 uRimColor;
  uniform float uOpacity;
  varying vec3 vNormalWorld;
  varying vec3 vViewDir;

  void main() {
    float ndv = clamp(abs(dot(normalize(vNormalWorld), normalize(vViewDir))), 0.0, 1.0);
    float rim = pow(1.0 - ndv, 1.85);
    vec3 col = mix(uCoreColor * 1.15, uRimColor * 1.48, rim);
    float alpha = (0.18 + 0.72 * rim) * uOpacity;
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

const TARGET_RING_VERT = /* glsl */ `
  varying vec2 vP;
  void main() {
    vP = uv * 2.0 - 1.0;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const TARGET_RING_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uMode; // 0 = surface, 1 = ledge, 2 = air, 3 = invalid
  uniform float uOpacity;
  varying vec2 vP;

  void main() {
    float r = length(vP);
    if (r > 1.0) discard;
    float ang = atan(vP.y, vP.x);

    if (uMode > 2.5) {
      // Invalid: broken segmented ring + crisp center cross
      float seg = smoothstep(0.18, 0.36, abs(sin(ang * 2.0 + 0.785)));
      float ring = exp(-pow((r - 0.62) * 18.0, 2.0)) * seg;
      float rotX = abs(vP.x * 0.707 - vP.y * 0.707);
      float rotY = abs(vP.x * 0.707 + vP.y * 0.707);
      float crossBar = (exp(-rotX * 28.0) + exp(-rotY * 28.0)) * smoothstep(0.38, 0.05, r);
      float edgeDark = exp(-pow((r - 0.62) * 11.0, 2.0)) * seg * 0.45;
      vec3 col = mix(vec3(0.18, 0.11, 0.14), vec3(0.92, 0.49, 0.44), clamp(ring + crossBar, 0.0, 1.0));
      float alpha = max(edgeDark, (ring * 0.85 + crossBar * 0.85)) * uOpacity;
      if (alpha < 0.01) discard;
      gl_FragColor = vec4(col, alpha);
      return;
    }

    float mainRing = exp(-pow((r - 0.64) * 20.0, 2.0));
    float innerRing = exp(-pow((r - 0.42) * 26.0, 2.0)) * 0.42;
    float tick = 0.65 + 0.35 * sin(ang * 4.0 + uTime * 2.4);
    float darkBorder = exp(-pow((r - 0.64) * 10.5, 2.0)) * 0.48;

    vec3 ringTint = uMode > 1.5
      ? vec3(0.74, 0.78, 1.0)
      : uMode > 0.5
        ? vec3(0.96, 0.91, 0.76)
        : vec3(0.96, 0.94, 1.0);
    vec3 edgeRim = vec3(0.16, 0.14, 0.30);

    vec3 col = mix(edgeRim, ringTint, clamp(mainRing * 1.15 + innerRing, 0.0, 1.0));
    float alpha = max(darkBorder, (mainRing * tick * 0.92 + innerRing)) * uOpacity;
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

const FOLD_RING_FRAG = /* glsl */ `
  uniform float uProgress;
  uniform float uKind; // 0 = depart, 1 = arrive
  uniform float uIsAir;
  uniform float uStrength;
  varying vec2 vP;

  void main() {
    float r = length(vP);
    if (r > 1.0) discard;

    float ringCenter = uKind < 0.5
      ? mix(0.72, 0.14, uProgress)
      : mix(0.24, 0.86, 1.0 - pow(1.0 - uProgress, 2.0));
    float band = exp(-pow((r - ringCenter) * 16.0, 2.0));
    float secondary = exp(-pow((r - ringCenter * 0.68) * 22.0, 2.0)) * 0.45;
    float darkRim = exp(-pow((r - ringCenter) * 9.5, 2.0)) * 0.38;

    float fade = uKind < 0.5
      ? (1.0 - uProgress) * (0.4 + 0.6 * uProgress)
      : pow(1.0 - uProgress, 1.55);

    vec3 tint = uIsAir > 0.5 ? vec3(0.95, 1.06, 1.48) : vec3(1.38, 1.32, 1.56);
    vec3 indigo = vec3(0.22, 0.19, 0.46);
    vec3 col = mix(indigo, tint, clamp(band + secondary, 0.0, 1.0));
    float alpha = max(darkRim, band + secondary) * fade * uStrength;
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

const FOLD_LENS_FRAG = /* glsl */ `
  uniform float uProgress;
  uniform float uKind; // 0 = depart, 1 = arrive
  uniform float uStrength;
  varying vec2 vP;

  void main() {
    float r = length(vP);
    if (r > 1.0) discard;

    float pinch = uKind < 0.5
      ? exp(-pow((r - mix(0.68, 0.08, uProgress)) * 12.0, 2.0))
      : exp(-pow((r - mix(0.12, 0.78, 1.0 - pow(1.0 - uProgress, 2.0))) * 12.0, 2.0));
    float core = exp(-r * r * (uKind < 0.5 ? 10.0 : 14.0)) * (1.0 - uProgress);
    float fade = 1.0 - uProgress;

    vec3 indigo = vec3(0.32, 0.28, 0.68);
    vec3 ivory = vec3(1.42, 1.38, 1.65);
    vec3 col = mix(indigo, ivory, clamp(core * 1.25 + pinch * 0.65, 0.0, 1.0));
    float alpha = (pinch * 0.58 + core * 0.52) * fade * uStrength;
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

function buildWireOutline(assembly: VisualAssembly): THREE.LineSegments {
  const positions: number[] = [];
  for (const comp of assembly.components) {
    if (comp.triCount === 0) continue;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(comp.positions, 3));
    const edges = new THREE.EdgesGeometry(g, 28);
    const arr = edges.getAttribute('position').array as Float32Array;
    for (let i = 0; i < arr.length; i++) positions.push(arr[i]);
    edges.dispose();
    g.dispose();
  }
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  const mat = new THREE.LineBasicMaterial({
    color: 0xe6e1ff,
    transparent: true,
    opacity: 0.72,
    depthTest: true,
    depthWrite: false,
  });
  const lines = new THREE.LineSegments(merged, mat);
  lines.renderOrder = 3;
  return lines;
}

function buildIndicatorArrow(upward: boolean): THREE.Mesh {
  const shape = new THREE.Shape();
  if (upward) {
    shape.moveTo(0, 0.22);
    shape.lineTo(0.16, 0.02);
    shape.lineTo(0.06, 0.02);
    shape.lineTo(0.06, -0.14);
    shape.lineTo(-0.06, -0.14);
    shape.lineTo(-0.06, 0.02);
    shape.lineTo(-0.16, 0.02);
    shape.closePath();
  } else {
    shape.moveTo(0, -0.22);
    shape.lineTo(0.16, -0.02);
    shape.lineTo(0.06, -0.02);
    shape.lineTo(0.06, 0.14);
    shape.lineTo(-0.06, 0.14);
    shape.lineTo(-0.06, -0.02);
    shape.lineTo(-0.16, -0.02);
    shape.closePath();
  }
  const geom = new THREE.ShapeGeometry(shape);
  const mat = new THREE.MeshBasicMaterial({
    color: upward ? 0xf5ecd2 : 0xb6beff,
    transparent: true,
    opacity: 0.9,
    side: THREE.DoubleSide,
    depthTest: true,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(geom, mat);
  mesh.renderOrder = 4;
  mesh.visible = false;
  return mesh;
}

export class TeleportEffects {
  private readonly scene: THREE.Scene;

  private readonly targetRing: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly upChevron: THREE.Mesh;
  private readonly downArrow: THREE.Mesh;

  private currentAssets: LoadedCharacterAssets | null = null;
  private previewRig: { pivot: THREE.Group; model: THREE.Group; root: THREE.Group; mat: THREE.ShaderMaterial } | null = null;
  private readonly echoSlots: EchoSlot[] = [];
  private nextEchoIdx = 0;

  private carryGhost: THREE.LineSegments | null = null;
  private carryGhostKey = '';

  private readonly foldRings: FoldRingSlot[] = [];
  private nextRingIdx = 0;

  private readonly foldLenses: FoldLensSlot[] = [];
  private nextLensIdx = 0;

  private readonly motes: SpatialMote[] = [];
  private readonly motePositions = new Float32Array(MOTE_COUNT * 3);
  private readonly moteColors = new Float32Array(MOTE_COUNT * 3);
  private readonly moteGeom = new THREE.BufferGeometry();
  private readonly motePoints: THREE.Points;
  private nextMoteIdx = 0;

  private aimTime = 0;

  constructor(scene: THREE.Scene, initialAssets: LoadedCharacterAssets) {
    this.scene = scene;

    const ringGeom = new THREE.PlaneGeometry(1.42, 1.42);
    const ringMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: { value: 0 },
        uMode: { value: 0 },
        uOpacity: { value: 0.92 },
      },
      vertexShader: TARGET_RING_VERT,
      fragmentShader: TARGET_RING_FRAG,
    });
    this.targetRing = new THREE.Mesh(ringGeom, ringMat);
    this.targetRing.renderOrder = 3;
    this.targetRing.visible = false;
    scene.add(this.targetRing);

    this.upChevron = buildIndicatorArrow(true);
    this.downArrow = buildIndicatorArrow(false);
    scene.add(this.upChevron, this.downArrow);

    const sharedQuad = new THREE.PlaneGeometry(2, 2);
    for (let i = 0; i < 8; i++) {
      const mat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        uniforms: {
          uProgress: { value: 0 },
          uKind: { value: 0 },
          uIsAir: { value: 0 },
          uStrength: { value: 1 },
        },
        vertexShader: TARGET_RING_VERT,
        fragmentShader: FOLD_RING_FRAG,
      });
      const mesh = new THREE.Mesh(sharedQuad, mat);
      mesh.renderOrder = 4;
      mesh.visible = false;
      scene.add(mesh);
      this.foldRings.push({
        mesh,
        age: 1,
        life: 0.12,
        kind: 'arrive',
        isAir: false,
        startScale: 0.25,
        endScale: 1.35,
        strength: 1,
        active: false,
      });
    }

    for (let i = 0; i < 6; i++) {
      const mat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        uniforms: {
          uProgress: { value: 0 },
          uKind: { value: 0 },
          uStrength: { value: 1 },
        },
        vertexShader: TARGET_RING_VERT,
        fragmentShader: FOLD_LENS_FRAG,
      });
      const mesh = new THREE.Mesh(sharedQuad, mat);
      mesh.renderOrder = 5;
      mesh.visible = false;
      scene.add(mesh);
      this.foldLenses.push({
        mesh,
        age: 1,
        life: 0.11,
        kind: 'arrive',
        maxScale: 0.9,
        strength: 1,
        active: false,
      });
    }

    for (let i = 0; i < MOTE_COUNT; i++) {
      this.motes.push({
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        age: 0,
        maxAge: 0.28,
      });
      this.motePositions[i * 3 + 1] = -999;
      this.moteColors[i * 3] = 0.95;
      this.moteColors[i * 3 + 1] = 0.93;
      this.moteColors[i * 3 + 2] = 1.0;
    }
    this.moteGeom.setAttribute(
      'position',
      new THREE.BufferAttribute(this.motePositions, 3).setUsage(THREE.DynamicDrawUsage)
    );
    this.moteGeom.setAttribute(
      'color',
      new THREE.BufferAttribute(this.moteColors, 3).setUsage(THREE.DynamicDrawUsage)
    );
    const moteMat = new THREE.PointsMaterial({
      size: 0.085,
      vertexColors: true,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      sizeAttenuation: true,
    });
    this.motePoints = new THREE.Points(this.moteGeom, moteMat);
    this.motePoints.frustumCulled = false;
    this.motePoints.renderOrder = 4;
    scene.add(this.motePoints);

    this.setCharacterAssets(initialAssets);
  }

  public setCharacterAssets(assets: LoadedCharacterAssets): void {
    if (this.currentAssets === assets) return;
    this.currentAssets = assets;

    if (this.previewRig) {
      this.scene.remove(this.previewRig.root);
      this.previewRig.mat.dispose();
      this.previewRig = null;
    }
    for (const slot of this.echoSlots) {
      this.scene.remove(slot.root);
      slot.material.dispose();
    }
    this.echoSlots.length = 0;

    // Build shared preview silhouette rig
    const previewMat = new THREE.ShaderMaterial({
      transparent: true,
      depthTest: true,
      depthWrite: false,
      uniforms: {
        uCoreColor: { value: new THREE.Color(0x6c68b8) },
        uRimColor: { value: new THREE.Color(0xf6f2ff) },
        uOpacity: { value: 0.72 },
      },
      vertexShader: SILHOUETTE_VERT,
      fragmentShader: SILHOUETTE_FRAG,
    });
    const pModel = cloneCharacterModel(assets.model);
    pModel.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = false;
        obj.receiveShadow = false;
        obj.material = previewMat;
      }
    });
    const pPivot = new THREE.Group();
    pPivot.add(pModel);
    const pRoot = new THREE.Group();
    pRoot.add(pPivot);
    pRoot.visible = false;
    this.scene.add(pRoot);
    this.previewRig = { pivot: pPivot, model: pModel, root: pRoot, mat: previewMat };

    // Build pooled departure echo rigs (3 slots)
    for (let i = 0; i < 3; i++) {
      const mat = new THREE.ShaderMaterial({
        transparent: true,
        depthTest: true,
        depthWrite: false,
        uniforms: {
          uCoreColor: { value: new THREE.Color(0x524c9e) },
          uRimColor: { value: new THREE.Color(0xf6f2ff) },
          uOpacity: { value: 0.0 },
        },
        vertexShader: SILHOUETTE_VERT,
        fragmentShader: SILHOUETTE_FRAG,
      });
      const model = cloneCharacterModel(assets.model);
      model.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.castShadow = false;
          obj.receiveShadow = false;
          obj.material = mat;
        }
      });
      const pivot = new THREE.Group();
      pivot.add(model);
      const root = new THREE.Group();
      root.add(pivot);
      root.visible = false;
      this.scene.add(root);
      this.echoSlots.push({ root, pivot, model, material: mat, age: 1, life: 0.078, active: false });
    }
  }

  public updateAimPreview(
    visible: boolean,
    resolution: RelocationResolution | null,
    character: SorcererCharacter,
    facingYaw: number,
    camera: THREE.Camera,
    heldEntityInfo: { id: number; generation: number; assembly: VisualAssembly } | null,
    settings: TeleportSettings,
    reducedMotion: boolean
  ): void {
    if (!visible || !resolution) {
      this.hideAimPreview();
      return;
    }

    if (!resolution.ok) {
      this.previewRig && (this.previewRig.root.visible = false);
      this.upChevron.visible = false;
      this.downArrow.visible = false;
      if (this.carryGhost) this.carryGhost.visible = false;

      if (resolution.candidate) {
        this.targetRing.visible = true;
        this.targetRing.position.copy(resolution.candidate).add(new THREE.Vector3(0, 0.04, 0));
        this.targetRing.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), UP);
        this.targetRing.scale.setScalar(0.82);
        this.targetRing.material.uniforms.uMode.value = 3;
        this.targetRing.material.uniforms.uOpacity.value = 0.85;
      } else {
        this.targetRing.visible = false;
      }
      return;
    }

    const dest = resolution.destination;
    const isAir = dest.mode === 'air';
    const normal = dest.surfaceNormal;

    this.targetRing.visible = true;
    this.targetRing.position.copy(dest.feet).addScaledVector(normal, 0.028);
    this.targetRing.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
    this.targetRing.scale.setScalar(isAir ? 0.92 : 1.0);
    this.targetRing.material.uniforms.uMode.value = isAir ? 2 : dest.ledgeAssisted ? 1 : 0;
    this.targetRing.material.uniforms.uOpacity.value = 0.94;

    if (dest.ledgeAssisted) {
      this.upChevron.visible = true;
      const bob = reducedMotion ? 0 : Math.sin(this.aimTime * 6.5) * 0.06;
      this.upChevron.position.copy(dest.feet).add(new THREE.Vector3(0, 0.44 + bob, 0));
      this.upChevron.quaternion.copy(camera.quaternion);
    } else {
      this.upChevron.visible = false;
    }

    if (isAir) {
      this.downArrow.visible = true;
      const bob = reducedMotion ? 0 : Math.sin(this.aimTime * 5.2) * 0.07;
      this.downArrow.position.copy(dest.feet).add(new THREE.Vector3(0, -0.22 - bob, 0));
      this.downArrow.quaternion.copy(camera.quaternion);
    } else {
      this.downArrow.visible = false;
    }

    if (this.previewRig) {
      const showSilhouette = settings.previewDetail === 'full';
      this.previewRig.root.visible = showSilhouette;
      if (showSilhouette) {
        this.previewRig.root.position.copy(dest.feet);
        this.previewRig.root.rotation.set(0, facingYaw + Math.PI, 0);
        character.copyVisualPoseTo(this.previewRig.model);
        this.previewRig.mat.uniforms.uCoreColor.value.setHex(
          isAir ? 0x5c66b8 : dest.ledgeAssisted ? 0x8d8360 : 0x6c68b8
        );
        this.previewRig.mat.uniforms.uRimColor.value.setHex(
          isAir ? 0xd4dcff : dest.ledgeAssisted ? 0xf7efd6 : 0xf6f2ff
        );
        this.previewRig.mat.uniforms.uOpacity.value = 0.68;
      }
    }

    if (heldEntityInfo && dest.carryPose && settings.previewDetail === 'full') {
      const key = `${heldEntityInfo.id}:${heldEntityInfo.generation}`;
      if (this.carryGhostKey !== key) {
        this.clearCarryGhost();
        this.carryGhost = buildWireOutline(heldEntityInfo.assembly);
        this.carryGhostKey = key;
        this.scene.add(this.carryGhost);
      }
      if (this.carryGhost) {
        this.carryGhost.visible = true;
        this.carryGhost.position.copy(dest.carryPose.position);
        this.carryGhost.quaternion.copy(dest.carryPose.quaternion);
      }
    } else if (this.carryGhost) {
      this.carryGhost.visible = false;
    }
  }

  public hideAimPreview(): void {
    this.targetRing.visible = false;
    this.upChevron.visible = false;
    this.downArrow.visible = false;
    if (this.previewRig) this.previewRig.root.visible = false;
    if (this.carryGhost) this.carryGhost.visible = false;
  }

  public spawnPassengerFold(origin: THREE.Vector3, destination: THREE.Vector3, radius: number,
    intensity: number, quiet: boolean): void {
    const scale = THREE.MathUtils.clamp(radius * 1.25, .65, 4);
    for (const kind of ['depart', 'arrive'] as const) {
      const arriving = kind === 'arrive';
      const slot = this.foldRings[this.nextRingIdx++ % this.foldRings.length];
      slot.active = true;
      slot.age = 0;
      slot.life = arriving ? .22 : .13;
      slot.kind = kind;
      slot.isAir = true;
      slot.startScale = scale * (arriving ? .32 : 1.15);
      slot.endScale = scale * (arriving ? 1.4 : .28);
      slot.strength = intensity * (quiet ? .42 : .72);
      slot.mesh.position.copy(arriving ? destination : origin);
      slot.mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), UP);
      slot.mesh.visible = true;
    }
  }

  public spawnTeleportSignature(
    originCenter: THREE.Vector3,
    originFeet: THREE.Vector3,
    originFacingYaw: number,
    character: SorcererCharacter,
    dest: ResolvedDestination,
    camera: THREE.Camera,
    firstPerson: boolean,
    settings: TeleportSettings,
    reducedMotion: boolean
  ): void {
    const intensity = reducedMotion ? 0.3 : settings.effectIntensity;
    const allowFlashy = !reducedMotion && !settings.reducedFlashes;

    // 1. Departure silhouette echo (40-90ms frozen pose)
    if (allowFlashy && settings.previewDetail === 'full' && this.echoSlots.length > 0 && !firstPerson) {
      const slot = this.echoSlots[this.nextEchoIdx++ % this.echoSlots.length];
      slot.active = true;
      slot.age = 0;
      slot.life = 0.075;
      slot.root.position.copy(originFeet);
      slot.root.rotation.set(0, originFacingYaw + Math.PI, 0);
      slot.root.scale.set(1, 1, 1);
      character.copyVisualPoseTo(slot.model);
      slot.material.uniforms.uOpacity.value = 0.75 * intensity;
      slot.root.visible = true;
    }

    // 2. Departure contracting spatial ring + air-fold lens
    const departRing = this.foldRings[this.nextRingIdx++ % this.foldRings.length];
    departRing.active = true;
    departRing.age = 0;
    departRing.life = 0.095;
    departRing.kind = 'depart';
    departRing.isAir = dest.mode === 'air';
    departRing.startScale = 1.05;
    departRing.endScale = 0.35;
    departRing.strength = intensity * (firstPerson ? 0.65 : 0.9);
    departRing.mesh.position.copy(originFeet).add(new THREE.Vector3(0, 0.06, 0));
    departRing.mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), UP);
    departRing.mesh.visible = true;

    if (allowFlashy) {
      const departLens = this.foldLenses[this.nextLensIdx++ % this.foldLenses.length];
      departLens.active = true;
      departLens.age = 0;
      departLens.life = 0.095;
      departLens.kind = 'depart';
      departLens.maxScale = 0.95;
      departLens.strength = intensity * 0.85;
      departLens.mesh.position.copy(originCenter);
      departLens.mesh.quaternion.copy(camera.quaternion);
      departLens.mesh.visible = true;
    }

    // 3. Arrival expanding spatial ring + localized distortion lens
    const arriveScale = firstPerson ? 0.72 : dest.mode === 'air' ? 0.88 : 1.08;
    const arriveRing = this.foldRings[this.nextRingIdx++ % this.foldRings.length];
    arriveRing.active = true;
    arriveRing.age = 0;
    arriveRing.life = 0.14;
    arriveRing.kind = 'arrive';
    arriveRing.isAir = dest.mode === 'air';
    arriveRing.startScale = 0.45 * arriveScale;
    arriveRing.endScale = 1.25 * arriveScale;
    arriveRing.strength = intensity * (firstPerson ? 0.55 : 0.95);
    arriveRing.mesh.position.copy(dest.feet).addScaledVector(dest.surfaceNormal, 0.05);
    arriveRing.mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dest.surfaceNormal);
    arriveRing.mesh.visible = true;

    if (allowFlashy) {
      const arriveLens = this.foldLenses[this.nextLensIdx++ % this.foldLenses.length];
      arriveLens.active = true;
      arriveLens.age = 0;
      arriveLens.life = 0.13;
      arriveLens.kind = 'arrive';
      arriveLens.maxScale = firstPerson ? 0.52 : 0.95;
      arriveLens.strength = intensity * (firstPerson ? 0.42 : 0.9);
      arriveLens.mesh.position.copy(dest.center);
      if (firstPerson) {
        const fwd = new THREE.Vector3();
        camera.getWorldDirection(fwd);
        arriveLens.mesh.position.copy(camera.position).addScaledVector(fwd, 0.9);
      }
      arriveLens.mesh.quaternion.copy(camera.quaternion);
      arriveLens.mesh.visible = true;
    }

    // 4. Fine short-lived spatial motes (fade completely <= 340ms, pooled ring buffer)
    if (!reducedMotion) {
      const departCount = Math.round(10 * intensity);
      const arriveCount = Math.round((firstPerson ? 8 : 16) * intensity);
      this.emitMotes(originCenter, departCount, true, dest.mode === 'air');
      this.emitMotes(dest.center, arriveCount, false, dest.mode === 'air');
    }
  }

  private emitMotes(
    center: THREE.Vector3,
    count: number,
    inward: boolean,
    isAir: boolean
  ): void {
    let any = false;
    for (let k = 0; k < count; k++) {
      const idx = this.nextMoteIdx++ % MOTE_COUNT;
      const m = this.motes[idx];
      const theta = Math.random() * Math.PI * 2;
      const spread = 0.25 + Math.random() * 0.55;
      const yOff = (Math.random() - 0.5) * 1.1;

      m.active = true;
      m.age = 0;
      m.maxAge = inward ? 0.16 + Math.random() * 0.08 : 0.2 + Math.random() * 0.13;
      m.pos.set(
        center.x + Math.cos(theta) * spread,
        center.y + yOff,
        center.z + Math.sin(theta) * spread
      );
      const radialSpeed = inward ? -(1.4 + Math.random() * 1.4) : 1.0 + Math.random() * 1.9;
      m.vel.set(
        Math.cos(theta) * radialSpeed,
        inward ? -yOff * 2.2 : 0.35 + Math.random() * 0.95,
        Math.sin(theta) * radialSpeed
      );

      const violet = Math.random() < 0.38;
      this.moteColors[idx * 3] = violet ? (isAir ? 0.72 : 0.78) : 0.96;
      this.moteColors[idx * 3 + 1] = violet ? 0.76 : 0.94;
      this.moteColors[idx * 3 + 2] = 1.0;
      any = true;
    }
    if (any) {
      this.moteGeom.attributes.color.needsUpdate = true;
    }
  }

  public update(realDt: number, camera: THREE.Camera): void {
    this.aimTime += realDt;
    if (this.targetRing.visible) {
      this.targetRing.material.uniforms.uTime.value = this.aimTime;
    }

    for (const slot of this.echoSlots) {
      if (!slot.active) continue;
      slot.age += realDt;
      const p = slot.age / slot.life;
      if (p >= 1) {
        slot.active = false;
        slot.root.visible = false;
        continue;
      }
      const pinch = 1 - p * 0.16;
      slot.root.scale.set(pinch, 1 + p * 0.04, pinch);
      slot.material.uniforms.uOpacity.value = 0.72 * Math.pow(1 - p, 1.8);
    }

    for (const r of this.foldRings) {
      if (!r.active) continue;
      r.age += realDt;
      const p = r.age / r.life;
      if (p >= 1) {
        r.active = false;
        r.mesh.visible = false;
        continue;
      }
      const s = THREE.MathUtils.lerp(r.startScale, r.endScale, p);
      r.mesh.scale.setScalar(s);
      r.mesh.material.uniforms.uProgress.value = p;
      r.mesh.material.uniforms.uKind.value = r.kind === 'depart' ? 0 : 1;
      r.mesh.material.uniforms.uIsAir.value = r.isAir ? 1 : 0;
      r.mesh.material.uniforms.uStrength.value = r.strength;
    }

    for (const l of this.foldLenses) {
      if (!l.active) continue;
      l.age += realDt;
      const p = l.age / l.life;
      if (p >= 1) {
        l.active = false;
        l.mesh.visible = false;
        continue;
      }
      l.mesh.quaternion.copy(camera.quaternion);
      const scale = l.kind === 'depart' ? l.maxScale * (1 - p * 0.55) : l.maxScale * (0.4 + p * 0.8);
      l.mesh.scale.setScalar(scale);
      l.mesh.material.uniforms.uProgress.value = p;
      l.mesh.material.uniforms.uKind.value = l.kind === 'depart' ? 0 : 1;
      l.mesh.material.uniforms.uStrength.value = l.strength;
    }

    let anyMotes = false;
    for (let i = 0; i < MOTE_COUNT; i++) {
      const m = this.motes[i];
      if (!m.active) continue;
      anyMotes = true;
      m.age += realDt;
      if (m.age >= m.maxAge) {
        m.active = false;
        this.motePositions[i * 3 + 1] = -999;
        continue;
      }
      m.vel.multiplyScalar(Math.exp(-realDt * 4.5));
      m.pos.addScaledVector(m.vel, realDt);
      this.motePositions[i * 3] = m.pos.x;
      this.motePositions[i * 3 + 1] = m.pos.y;
      this.motePositions[i * 3 + 2] = m.pos.z;
    }
    if (anyMotes) {
      this.moteGeom.attributes.position.needsUpdate = true;
    }
  }

  private clearCarryGhost(): void {
    if (this.carryGhost) {
      this.scene.remove(this.carryGhost);
      this.carryGhost.geometry.dispose();
      (this.carryGhost.material as THREE.Material).dispose();
      this.carryGhost = null;
      this.carryGhostKey = '';
    }
  }

  public clear(): void {
    this.hideAimPreview();
    this.clearCarryGhost();
    for (const slot of this.echoSlots) {
      slot.active = false;
      slot.root.visible = false;
    }
    for (const r of this.foldRings) {
      r.active = false;
      r.mesh.visible = false;
    }
    for (const l of this.foldLenses) {
      l.active = false;
      l.mesh.visible = false;
    }
    for (let i = 0; i < MOTE_COUNT; i++) {
      this.motes[i].active = false;
      this.motePositions[i * 3 + 1] = -999;
    }
    this.moteGeom.attributes.position.needsUpdate = true;
  }
}
