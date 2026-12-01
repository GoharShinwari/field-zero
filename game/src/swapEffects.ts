import * as THREE from 'three';
import { cloneCharacterModel, LoadedCharacterAssets } from './assetLoader';
import { SorcererCharacter } from './character';
import { SwapSettings } from './config';
import { VisualAssembly } from './meshSlicer';
import { PhysicsRegistry, SliceableEntity } from './physics';
import { SwapCommitEvent, SwapResolution } from './swapValidation';

const UP = new THREE.Vector3(0, 1, 0);
const MOTE_COUNT = 120;

interface EchoSlot {
  root: THREE.Group;
  pivot: THREE.Group;
  model: THREE.Group;
  material: THREE.ShaderMaterial;
  age: number;
  life: number;
  active: boolean;
}

interface SwapRingSlot {
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  age: number;
  life: number;
  isArrival: boolean;
  isTeal: boolean;
  startScale: number;
  endScale: number;
  strength: number;
  active: boolean;
}

interface SwapLensSlot {
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  age: number;
  life: number;
  isTeal: boolean;
  maxScale: number;
  strength: number;
  active: boolean;
}

interface SwapMote {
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

const QUAD_VERT = /* glsl */ `
  varying vec2 vP;
  void main() {
    vP = uv * 2.0 - 1.0;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

// Mode: 0 = ivory valid, 1 = teal valid, 2 = invalid
const FOOTPRINT_RING_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uTone;
  uniform float uAir;
  uniform float uOpacity;
  varying vec2 vP;

  void main() {
    float r = length(vP);
    if (r > 1.0) discard;
    float ang = atan(vP.y, vP.x);

    if (uTone > 1.5) {
      float seg = smoothstep(0.18, 0.36, abs(sin(ang * 2.0 + 0.785)));
      float ring = exp(-pow((r - 0.64) * 18.0, 2.0)) * seg;
      float rx = abs(vP.x * 0.707 - vP.y * 0.707);
      float ry = abs(vP.x * 0.707 + vP.y * 0.707);
      float crossBar = (exp(-rx * 28.0) + exp(-ry * 28.0)) * smoothstep(0.36, 0.04, r);
      vec3 col = mix(vec3(0.20, 0.11, 0.14), vec3(0.93, 0.48, 0.43), clamp(ring + crossBar, 0.0, 1.0));
      float alpha = max(ring * 0.9, crossBar * 0.85) * uOpacity;
      if (alpha < 0.01) discard;
      gl_FragColor = vec4(col, alpha);
      return;
    }

    float mainRing = exp(-pow((r - 0.66) * 20.0, 2.0));
    float innerRing = exp(-pow((r - 0.44) * 24.0, 2.0)) * (uAir > 0.5 ? 0.55 : 0.32);
    float pulse = 0.7 + 0.3 * sin(ang * (uTone > 0.5 ? 3.0 : 4.0) + uTime * 2.6);
    float darkRim = exp(-pow((r - 0.66) * 10.0, 2.0)) * 0.45;

    vec3 ivory = vec3(0.98, 0.92, 0.76);
    vec3 teal = vec3(0.62, 0.92, 0.94);
    vec3 tint = uTone > 0.5 ? teal : ivory;
    vec3 deep = vec3(0.12, 0.17, 0.28);

    vec3 col = mix(deep, tint, clamp(mainRing * 1.15 + innerRing, 0.0, 1.0));
    float alpha = max(darkRim, mainRing * pulse * 0.92 + innerRing) * uOpacity;
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

// Billboarded A (diamond) or B (circular brackets) marker
const BEACON_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uKind; // 0 = diamond A (ivory), 1 = brackets B (teal)
  uniform float uState; // 0 = valid, 1 = dim/obstructed, 2 = invalid
  varying vec2 vP;

  void main() {
    float r = length(vP);
    if (r > 1.0) discard;

    vec3 col;
    float shapeAlpha = 0.0;

    if (uKind < 0.5) {
      float d = abs(vP.x) + abs(vP.y);
      float outer = exp(-pow((d - 0.68) * 16.0, 2.0));
      float inner = exp(-pow((d - 0.32) * 14.0, 2.0)) * 0.65;
      float border = exp(-pow((d - 0.68) * 9.0, 2.0)) * 0.48;
      shapeAlpha = max(border, outer + inner);
      col = uState > 1.5
        ? vec3(0.92, 0.46, 0.42)
        : uState > 0.5
          ? vec3(0.75, 0.68, 0.54)
          : vec3(0.98, 0.87, 0.58);
    } else {
      float ang = atan(vP.y, vP.x);
      float arcs = smoothstep(0.15, 0.42, abs(cos(ang * 2.0)));
      float outer = exp(-pow((r - 0.68) * 17.0, 2.0)) * arcs;
      float dotC = exp(-r * r * 36.0) * 0.7;
      float border = exp(-pow((r - 0.68) * 9.0, 2.0)) * arcs * 0.44;
      shapeAlpha = max(border, outer + dotC);
      col = uState > 1.5
        ? vec3(0.92, 0.46, 0.42)
        : vec3(0.55, 0.90, 0.92);
    }

    float pulse = 0.85 + 0.15 * sin(uTime * 3.8);
    float alpha = shapeAlpha * (uState > 0.5 && uState < 1.5 ? 0.52 : 0.94) * pulse;
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

const SWAP_FOLD_RING_FRAG = /* glsl */ `
  uniform float uProgress;
  uniform float uArrival;
  uniform float uTeal;
  uniform float uStrength;
  varying vec2 vP;

  void main() {
    float r = length(vP);
    if (r > 1.0) discard;

    float ringPos = uArrival < 0.5
      ? mix(0.76, 0.16, uProgress)
      : mix(0.22, 0.88, 1.0 - pow(1.0 - uProgress, 2.0));
    float band = exp(-pow((r - ringPos) * 17.0, 2.0));
    float arcAccent = exp(-pow((r - ringPos * 0.66) * 24.0, 2.0)) * 0.46;
    float edgeDark = exp(-pow((r - ringPos) * 9.5, 2.0)) * 0.36;
    float fade = pow(1.0 - uProgress, 1.45);

    vec3 tint = uTeal > 0.5 ? vec3(0.76, 1.26, 1.32) : vec3(1.42, 1.26, 0.92);
    vec3 indigo = vec3(0.16, 0.22, 0.42);
    vec3 col = mix(indigo, tint, clamp(band + arcAccent, 0.0, 1.0));
    float alpha = max(edgeDark, band + arcAccent) * fade * uStrength;
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

const SWAP_LENS_FRAG = /* glsl */ `
  uniform float uProgress;
  uniform float uTeal;
  uniform float uStrength;
  varying vec2 vP;

  void main() {
    float r = length(vP);
    if (r > 1.0) discard;
    float pinch = exp(-pow((r - mix(0.65, 0.14, uProgress)) * 12.0, 2.0));
    float core = exp(-r * r * 11.0) * (1.0 - uProgress);
    float fade = 1.0 - uProgress;
    vec3 tint = uTeal > 0.5 ? vec3(0.72, 1.24, 1.30) : vec3(1.38, 1.22, 0.88);
    vec3 deep = vec3(0.18, 0.22, 0.42);
    vec3 col = mix(deep, tint, clamp(core * 1.25 + pinch * 0.65, 0.0, 1.0));
    float alpha = (pinch * 0.54 + core * 0.48) * fade * uStrength;
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

function buildWireOutline(assembly: VisualAssembly, color: number, opacity: number): THREE.LineSegments {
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
    color,
    transparent: true,
    opacity,
    depthTest: true,
    depthWrite: false,
  });
  const lines = new THREE.LineSegments(merged, mat);
  lines.renderOrder = 3;
  return lines;
}

interface OutlineCacheSlot {
  mesh: THREE.LineSegments | null;
  key: string;
}

export class SwapEffects {
  private readonly scene: THREE.Scene;

  private currentAssets: LoadedCharacterAssets | null = null;
  private previewRig: { pivot: THREE.Group; model: THREE.Group; root: THREE.Group; mat: THREE.ShaderMaterial } | null = null;
  private readonly echoSlots: EchoSlot[] = [];
  private nextEchoIdx = 0;

  private readonly outlineHoverA: OutlineCacheSlot = { mesh: null, key: '' };
  private readonly outlineHoverB: OutlineCacheSlot = { mesh: null, key: '' };
  private readonly ghostDestA: OutlineCacheSlot = { mesh: null, key: '' };
  private readonly ghostDestB: OutlineCacheSlot = { mesh: null, key: '' };
  private readonly ghostHeld: OutlineCacheSlot = { mesh: null, key: '' };

  private readonly beaconA: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly beaconB: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly slotRingA: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly slotRingB: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;

  private readonly foldRings: SwapRingSlot[] = [];
  private nextRingIdx = 0;
  private readonly foldLenses: SwapLensSlot[] = [];
  private nextLensIdx = 0;

  private readonly motes: SwapMote[] = [];
  private readonly motePositions = new Float32Array(MOTE_COUNT * 3);
  private readonly moteColors = new Float32Array(MOTE_COUNT * 3);
  private readonly moteGeom = new THREE.BufferGeometry();
  private readonly motePoints: THREE.Points;
  private nextMoteIdx = 0;

  private animTime = 0;

  constructor(scene: THREE.Scene, initialAssets: LoadedCharacterAssets) {
    this.scene = scene;

    const quad = new THREE.PlaneGeometry(2, 2);
    const ringGeom = new THREE.PlaneGeometry(1.4, 1.4);

    this.beaconA = new THREE.Mesh(
      new THREE.PlaneGeometry(0.62, 0.62),
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        depthTest: true,
        side: THREE.DoubleSide,
        uniforms: { uTime: { value: 0 }, uKind: { value: 0 }, uState: { value: 0 } },
        vertexShader: QUAD_VERT,
        fragmentShader: BEACON_FRAG,
      })
    );
    this.beaconA.renderOrder = 4;
    this.beaconA.visible = false;

    this.beaconB = new THREE.Mesh(
      new THREE.PlaneGeometry(0.56, 0.56),
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        depthTest: true,
        side: THREE.DoubleSide,
        uniforms: { uTime: { value: 0 }, uKind: { value: 1 }, uState: { value: 0 } },
        vertexShader: QUAD_VERT,
        fragmentShader: BEACON_FRAG,
      })
    );
    this.beaconB.renderOrder = 4;
    this.beaconB.visible = false;

    this.slotRingA = new THREE.Mesh(
      ringGeom,
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        uniforms: { uTime: { value: 0 }, uTone: { value: 0 }, uAir: { value: 0 }, uOpacity: { value: 0.9 } },
        vertexShader: QUAD_VERT,
        fragmentShader: FOOTPRINT_RING_FRAG,
      })
    );
    this.slotRingA.renderOrder = 3;
    this.slotRingA.visible = false;

    this.slotRingB = new THREE.Mesh(
      ringGeom,
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        uniforms: { uTime: { value: 0 }, uTone: { value: 1 }, uAir: { value: 0 }, uOpacity: { value: 0.9 } },
        vertexShader: QUAD_VERT,
        fragmentShader: FOOTPRINT_RING_FRAG,
      })
    );
    this.slotRingB.renderOrder = 3;
    this.slotRingB.visible = false;

    scene.add(this.beaconA, this.beaconB, this.slotRingA, this.slotRingB);

    for (let i = 0; i < 24; i++) {
      const mat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        uniforms: {
          uProgress: { value: 0 },
          uArrival: { value: 0 },
          uTeal: { value: 0 },
          uStrength: { value: 1 },
        },
        vertexShader: QUAD_VERT,
        fragmentShader: SWAP_FOLD_RING_FRAG,
      });
      const mesh = new THREE.Mesh(quad, mat);
      mesh.renderOrder = 4;
      mesh.visible = false;
      scene.add(mesh);
      this.foldRings.push({
        mesh,
        age: 1,
        life: 0.14,
        isArrival: false,
        isTeal: false,
        startScale: 0.3,
        endScale: 1.2,
        strength: 1,
        active: false,
      });
    }

    for (let i = 0; i < 16; i++) {
      const mat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        uniforms: { uProgress: { value: 0 }, uTeal: { value: 0 }, uStrength: { value: 1 } },
        vertexShader: QUAD_VERT,
        fragmentShader: SWAP_LENS_FRAG,
      });
      const mesh = new THREE.Mesh(quad, mat);
      mesh.renderOrder = 5;
      mesh.visible = false;
      scene.add(mesh);
      this.foldLenses.push({
        mesh,
        age: 1,
        life: 0.11,
        isTeal: false,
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
        maxAge: 0.25,
      });
      this.motePositions[i * 3 + 1] = -999;
      this.moteColors[i * 3] = 0.98;
      this.moteColors[i * 3 + 1] = 0.92;
      this.moteColors[i * 3 + 2] = 0.78;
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
      size: 0.08,
      vertexColors: true,
      transparent: true,
      opacity: 0.88,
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

    const previewMat = new THREE.ShaderMaterial({
      transparent: true,
      depthTest: true,
      depthWrite: false,
      uniforms: {
        uCoreColor: { value: new THREE.Color(0x467f8c) },
        uRimColor: { value: new THREE.Color(0xf8edd1) },
        uOpacity: { value: 0.7 },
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

    for (let i = 0; i < 3; i++) {
      const mat = new THREE.ShaderMaterial({
        transparent: true,
        depthTest: true,
        depthWrite: false,
        uniforms: {
          uCoreColor: { value: new THREE.Color(0x3a6e7c) },
          uRimColor: { value: new THREE.Color(0xf7ebd0) },
          uOpacity: { value: 0 },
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
      this.echoSlots.push({ root, pivot, model, material: mat, age: 1, life: 0.072, active: false });
    }
  }

  private updateOutlineSlot(
    slot: OutlineCacheSlot,
    entity: SliceableEntity | undefined,
    pos: THREE.Vector3 | undefined,
    quat: THREE.Quaternion | undefined,
    colorHex: number,
    opacity: number
  ): void {
    if (!entity || !pos || !quat) {
      if (slot.mesh) slot.mesh.visible = false;
      return;
    }
    const key = `${entity.id}:${entity.generation}:${colorHex}`;
    if (slot.key !== key) {
      this.disposeOutlineSlot(slot);
      slot.mesh = buildWireOutline(entity.assembly, colorHex, opacity);
      slot.key = key;
      this.scene.add(slot.mesh);
    }
    if (slot.mesh) {
      slot.mesh.visible = true;
      slot.mesh.position.copy(pos);
      slot.mesh.quaternion.copy(quat);
      (slot.mesh.material as THREE.LineBasicMaterial).opacity = opacity;
    }
  }

  private disposeOutlineSlot(slot: OutlineCacheSlot): void {
    if (slot.mesh) {
      this.scene.remove(slot.mesh);
      slot.mesh.geometry.dispose();
      (slot.mesh.material as THREE.Material).dispose();
      slot.mesh = null;
      slot.key = '';
    }
  }

  public updateVisuals(args: {
    physics: PhysicsRegistry;
    camera: THREE.Camera;
    character: SorcererCharacter;
    facingYaw: number;
    playerCenterOffsetFromFeet: number;
    selfPrecisionAim: boolean;
    hoverEntity?: SliceableEntity;
    hoverValid: boolean;
    remoteAEntity?: SliceableEntity;
    remoteAState: 'valid' | 'obstructed' | 'out_of_range' | 'none';
    resolution: SwapResolution | null;
    heldEntity?: SliceableEntity | null;
  }): void {
    const {
      physics,
      camera,
      character,
      facingYaw,
      playerCenterOffsetFromFeet,
      selfPrecisionAim,
      hoverEntity,
      hoverValid,
      remoteAEntity,
      remoteAState,
      resolution,
      heldEntity,
    } = args;

    // 1. Remote A marker + outline
    if (remoteAEntity) {
      const aColor = remoteAState === 'valid' ? 0xf5d68a : remoteAState === 'obstructed' ? 0xc2ab76 : 0xe47e6e;
      this.updateOutlineSlot(
        this.outlineHoverA,
        remoteAEntity,
        remoteAEntity.currPos,
        remoteAEntity.currQuat,
        aColor,
        remoteAState === 'valid' ? 0.78 : 0.48
      );
      this.beaconA.visible = true;
      const topY = remoteAEntity.currPos.y + Math.max(0.35, remoteAEntity.assembly.max.y) + 0.42;
      this.beaconA.position.set(remoteAEntity.currPos.x, topY, remoteAEntity.currPos.z);
      this.beaconA.quaternion.copy(camera.quaternion);
      this.beaconA.material.uniforms.uState.value =
        remoteAState === 'valid' ? 0 : remoteAState === 'obstructed' ? 1 : 2;
    } else if (hoverEntity) {
      const color = hoverValid ? 0xf5d68a : 0xe47e6e;
      this.updateOutlineSlot(
        this.outlineHoverA,
        hoverEntity,
        hoverEntity.currPos,
        hoverEntity.currQuat,
        color,
        hoverValid ? 0.72 : 0.56
      );
      this.beaconA.visible = false;
    } else {
      this.updateOutlineSlot(this.outlineHoverA, undefined, undefined, undefined, 0, 0);
      this.beaconA.visible = false;
    }

    // 2. Remote B hover highlight when A is locked
    if (remoteAEntity && hoverEntity && hoverEntity.id !== remoteAEntity.id) {
      const bValid = resolution?.ok === true;
      const bColor = bValid ? 0x8ae0e2 : 0xe47e6e;
      this.updateOutlineSlot(
        this.outlineHoverB,
        hoverEntity,
        hoverEntity.currPos,
        hoverEntity.currQuat,
        bColor,
        bValid ? 0.78 : 0.56
      );
      this.beaconB.visible = true;
      const topY = hoverEntity.currPos.y + Math.max(0.35, hoverEntity.assembly.max.y) + 0.42;
      this.beaconB.position.set(hoverEntity.currPos.x, topY, hoverEntity.currPos.z);
      this.beaconB.quaternion.copy(camera.quaternion);
      this.beaconB.material.uniforms.uState.value = bValid ? 0 : 2;
    } else {
      this.updateOutlineSlot(this.outlineHoverB, undefined, undefined, undefined, 0, 0);
      this.beaconB.visible = false;
    }

    // 3. Detailed destination previews (when holding Q in self swap, OR hovering valid/invalid B in remote swap)
    if (selfPrecisionAim && resolution) {
      if (resolution.ok) {
        const { moveA, moveB } = resolution.plan;
        // Player arrival silhouette & ring at target's resolved slot
        const playerFeet = new THREE.Vector3(
          moveA.newPos.x,
          moveA.newPos.y - playerCenterOffsetFromFeet,
          moveA.newPos.z
        );
        if (this.previewRig) {
          this.previewRig.root.visible = true;
          this.previewRig.root.position.copy(playerFeet);
          this.previewRig.root.rotation.set(0, facingYaw + Math.PI, 0);
          character.copyVisualPoseTo(this.previewRig.model);
          this.previewRig.mat.uniforms.uCoreColor.value.setHex(0x467f8c);
          this.previewRig.mat.uniforms.uRimColor.value.setHex(0xf8edd1);
          this.previewRig.mat.uniforms.uOpacity.value = 0.68;
        }
        this.positionSlotRing(
          this.slotRingA,
          moveA.destSlot.kind === 'supported' ? moveA.destSlot.anchor : playerFeet,
          moveA.destSlot.normal,
          0,
          moveA.destSlot.kind === 'air' ? 1 : 0,
          0.95
        );

        // Held item ghost if composite carry
        if (heldEntity && moveA.heldMove) {
          this.updateOutlineSlot(
            this.ghostHeld,
            heldEntity,
            moveA.heldMove.newPos,
            moveA.heldMove.newQuat,
            0x8ae0e2,
            0.7
          );
        } else {
          this.updateOutlineSlot(this.ghostHeld, undefined, undefined, undefined, 0, 0);
        }

        // Target entity arrival wireframe + ring at player's old slot
        const entB =
          moveB.participant.kind === 'entity'
            ? physics.entities.get(moveB.participant.ref.id)
            : undefined;
        this.updateOutlineSlot(
          this.ghostDestB,
          entB,
          moveB.newPos,
          moveB.newQuat,
          0xf5d68a,
          0.66
        );
        this.positionSlotRing(
          this.slotRingB,
          moveB.destSlot.kind === 'supported' ? moveB.destSlot.anchor : moveB.newPos,
          moveB.destSlot.normal,
          1,
          moveB.destSlot.kind === 'air' ? 1 : 0,
          Math.max(0.65, Math.min(1.5, entB?.assembly.boundingRadius ?? 0.85))
        );
        this.updateOutlineSlot(this.ghostDestA, undefined, undefined, undefined, 0, 0);
      } else {
        if (this.previewRig) this.previewRig.root.visible = false;
        this.updateOutlineSlot(this.ghostHeld, undefined, undefined, undefined, 0, 0);
        this.updateOutlineSlot(this.ghostDestA, undefined, undefined, undefined, 0, 0);
        this.updateOutlineSlot(this.ghostDestB, undefined, undefined, undefined, 0, 0);

        // Show endpoint-specific invalid ring at whichever side failed
        if (resolution.failedSide === 'A' && resolution.candidateA) {
          this.positionSlotRing(this.slotRingA, resolution.candidateA, UP, 2, 0, 0.92);
          this.slotRingB.visible = false;
        } else if (resolution.failedSide === 'B' && resolution.candidateB) {
          this.slotRingA.visible = false;
          this.positionSlotRing(this.slotRingB, resolution.candidateB, UP, 2, 0, 0.92);
        } else if (resolution.candidateB) {
          this.slotRingA.visible = false;
          this.positionSlotRing(this.slotRingB, resolution.candidateB, UP, 2, 0, 0.92);
        } else {
          this.slotRingA.visible = false;
          this.slotRingB.visible = false;
        }
      }
      return;
    }

    // Remote A+B destination ghost preview when hovering B
    if (this.previewRig) this.previewRig.root.visible = false;
    this.updateOutlineSlot(this.ghostHeld, undefined, undefined, undefined, 0, 0);

    if (remoteAEntity && hoverEntity && hoverEntity.id !== remoteAEntity.id && resolution) {
      if (resolution.ok) {
        const { moveA, moveB } = resolution.plan;
        this.updateOutlineSlot(
          this.ghostDestA,
          remoteAEntity,
          moveA.newPos,
          moveA.newQuat,
          0xf5d68a,
          0.62
        );
        this.updateOutlineSlot(
          this.ghostDestB,
          hoverEntity,
          moveB.newPos,
          moveB.newQuat,
          0x8ae0e2,
          0.62
        );
        this.positionSlotRing(
          this.slotRingA,
          moveA.destSlot.kind === 'supported' ? moveA.destSlot.anchor : moveA.newPos,
          moveA.destSlot.normal,
          0,
          moveA.destSlot.kind === 'air' ? 1 : 0,
          Math.max(0.65, Math.min(1.4, remoteAEntity.assembly.boundingRadius))
        );
        this.positionSlotRing(
          this.slotRingB,
          moveB.destSlot.kind === 'supported' ? moveB.destSlot.anchor : moveB.newPos,
          moveB.destSlot.normal,
          1,
          moveB.destSlot.kind === 'air' ? 1 : 0,
          Math.max(0.65, Math.min(1.4, hoverEntity.assembly.boundingRadius))
        );
      } else {
        this.updateOutlineSlot(this.ghostDestA, undefined, undefined, undefined, 0, 0);
        this.updateOutlineSlot(this.ghostDestB, undefined, undefined, undefined, 0, 0);
        if (resolution.failedSide === 'A' && resolution.candidateA) {
          this.positionSlotRing(this.slotRingA, resolution.candidateA, UP, 2, 0, 0.9);
          this.slotRingB.visible = false;
        } else if (resolution.candidateB) {
          this.slotRingA.visible = false;
          this.positionSlotRing(this.slotRingB, resolution.candidateB, UP, 2, 0, 0.9);
        } else {
          this.slotRingA.visible = false;
          this.slotRingB.visible = false;
        }
      }
      return;
    }

    this.updateOutlineSlot(this.ghostDestA, undefined, undefined, undefined, 0, 0);
    this.updateOutlineSlot(this.ghostDestB, undefined, undefined, undefined, 0, 0);
    this.slotRingA.visible = false;
    this.slotRingB.visible = false;
  }

  private positionSlotRing(
    ring: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>,
    pos: THREE.Vector3,
    normal: THREE.Vector3,
    tone: number,
    isAir: number,
    scale: number
  ): void {
    ring.visible = true;
    ring.position.copy(pos).addScaledVector(normal, 0.03);
    ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
    ring.scale.setScalar(scale);
    ring.material.uniforms.uTone.value = tone;
    ring.material.uniforms.uAir.value = isAir;
  }

  public spawnCommitSignature(
    ev: SwapCommitEvent,
    character: SorcererCharacter,
    playerFeetAtOrigin: THREE.Vector3,
    camera: THREE.Camera,
    firstPerson: boolean,
    settings: SwapSettings,
    reducedMotion: boolean
  ): void {
    const intensity = reducedMotion ? 0.25 : settings.effectIntensity;
    if (intensity <= 0.01) return;

    const allowFlashy = !reducedMotion && !settings.reducedFlashes;
    // Attenuate overlapping endpoints so two close swaps don't stack blinding halos
    const separation = ev.aOldPos.distanceTo(ev.bOldPos);
    const overlapDamp = THREE.MathUtils.clamp(separation / 2.2, 0.55, 1.0);
    const str = intensity * overlapDamp;

    // 1. Self-swap player departure echo (72ms pose capture)
    if (!ev.isRemote && allowFlashy && !firstPerson && this.echoSlots.length > 0) {
      const slot = this.echoSlots[this.nextEchoIdx++ % this.echoSlots.length];
      slot.active = true;
      slot.age = 0;
      slot.life = 0.072;
      slot.root.position.copy(playerFeetAtOrigin);
      slot.root.rotation.set(0, ev.playerFacingYaw + Math.PI, 0);
      slot.root.scale.set(1, 1, 1);
      character.copyVisualPoseTo(slot.model);
      slot.material.uniforms.uOpacity.value = 0.72 * str;
      slot.root.visible = true;
    }

    // 2. Paired synchronized spatial fold rings at both endpoints
    const radA = THREE.MathUtils.clamp(ev.aRadius * 1.15, 0.55, 1.65);
    const radB = THREE.MathUtils.clamp(ev.bRadius * 1.15, 0.55, 1.65);

    const spawnRingPair = (
      pos: THREE.Vector3,
      normal: THREE.Vector3,
      radius: number,
      isTeal: boolean,
      isFpLocal: boolean
    ) => {
      const depart = this.foldRings[this.nextRingIdx++ % this.foldRings.length];
      depart.active = true;
      depart.age = 0;
      depart.life = 0.1;
      depart.isArrival = false;
      depart.isTeal = isTeal;
      depart.startScale = radius * (isFpLocal ? 0.65 : 1.05);
      depart.endScale = radius * 0.28;
      depart.strength = str * (isFpLocal ? 0.55 : 0.9);
      depart.mesh.position.copy(pos).addScaledVector(normal, 0.04);
      depart.mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
      depart.mesh.visible = true;

      const arrive = this.foldRings[this.nextRingIdx++ % this.foldRings.length];
      arrive.active = true;
      arrive.age = 0;
      arrive.life = 0.16;
      arrive.isArrival = true;
      arrive.isTeal = !isTeal;
      arrive.startScale = radius * 0.35;
      arrive.endScale = radius * (isFpLocal ? 0.85 : 1.3);
      arrive.strength = str * (isFpLocal ? 0.5 : 0.94);
      arrive.mesh.position.copy(pos).addScaledVector(normal, 0.05);
      arrive.mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
      arrive.mesh.visible = true;

      if (allowFlashy) {
        const lens = this.foldLenses[this.nextLensIdx++ % this.foldLenses.length];
        lens.active = true;
        lens.age = 0;
        lens.life = 0.115;
        lens.isTeal = isTeal;
        lens.maxScale = radius * (isFpLocal ? 0.5 : 0.9);
        lens.strength = str * (isFpLocal ? 0.4 : 0.85);
        lens.mesh.position.copy(pos);
        if (isFpLocal) {
          const fwd = new THREE.Vector3();
          camera.getWorldDirection(fwd);
          lens.mesh.position.copy(camera.position).addScaledVector(fwd, 0.95);
        }
        lens.mesh.quaternion.copy(camera.quaternion);
        lens.mesh.visible = true;
      }
    };

    const posSlotA = ev.aOldSlot.kind === 'supported' ? ev.aOldSlot.anchor : ev.aOldPos;
    const posSlotB = ev.bOldSlot.kind === 'supported' ? ev.bOldSlot.anchor : ev.bOldPos;
    spawnRingPair(posSlotA, ev.aOldSlot.normal, radA, false, false);
    spawnRingPair(posSlotB, ev.bOldSlot.normal, radB, true, !ev.isRemote && firstPerson);

    // 3. Residual ivory & teal motes at both endpoints
    if (!reducedMotion) {
      const count = Math.round(14 * str);
      this.emitMotes(ev.aOldPos, count, false);
      this.emitMotes(ev.bOldPos, count, true);
    }
  }

  private emitMotes(center: THREE.Vector3, count: number, tealBias: boolean): void {
    let any = false;
    for (let k = 0; k < count; k++) {
      const idx = this.nextMoteIdx++ % MOTE_COUNT;
      const m = this.motes[idx];
      const theta = Math.random() * Math.PI * 2;
      const spread = 0.2 + Math.random() * 0.5;
      const yOff = (Math.random() - 0.35) * 0.9;

      m.active = true;
      m.age = 0;
      m.maxAge = 0.18 + Math.random() * 0.12;
      m.pos.set(
        center.x + Math.cos(theta) * spread,
        center.y + yOff,
        center.z + Math.sin(theta) * spread
      );
      const speed = 1.0 + Math.random() * 1.8;
      m.vel.set(Math.cos(theta) * speed, 0.35 + Math.random() * 0.95, Math.sin(theta) * speed);

      const useTeal = Math.random() < (tealBias ? 0.65 : 0.35);
      this.moteColors[idx * 3] = useTeal ? 0.56 : 0.99;
      this.moteColors[idx * 3 + 1] = useTeal ? 0.90 : 0.92;
      this.moteColors[idx * 3 + 2] = useTeal ? 0.92 : 0.74;
      any = true;
    }
    if (any) this.moteGeom.attributes.color.needsUpdate = true;
  }

  public update(realDt: number, camera: THREE.Camera): void {
    this.animTime += realDt;
    this.beaconA.material.uniforms.uTime.value = this.animTime;
    this.beaconB.material.uniforms.uTime.value = this.animTime;
    this.slotRingA.material.uniforms.uTime.value = this.animTime;
    this.slotRingB.material.uniforms.uTime.value = this.animTime;

    for (const slot of this.echoSlots) {
      if (!slot.active) continue;
      slot.age += realDt;
      const p = slot.age / slot.life;
      if (p >= 1) {
        slot.active = false;
        slot.root.visible = false;
        continue;
      }
      const pinch = 1 - p * 0.15;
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
      r.mesh.scale.setScalar(THREE.MathUtils.lerp(r.startScale, r.endScale, p));
      r.mesh.material.uniforms.uProgress.value = p;
      r.mesh.material.uniforms.uArrival.value = r.isArrival ? 1 : 0;
      r.mesh.material.uniforms.uTeal.value = r.isTeal ? 1 : 0;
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
      l.mesh.scale.setScalar(l.maxScale * (0.45 + p * 0.65));
      l.mesh.material.uniforms.uProgress.value = p;
      l.mesh.material.uniforms.uTeal.value = l.isTeal ? 1 : 0;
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

  public hideTargeting(): void {
    this.beaconA.visible = false;
    this.beaconB.visible = false;
    this.slotRingA.visible = false;
    this.slotRingB.visible = false;
    if (this.previewRig) this.previewRig.root.visible = false;
    this.updateOutlineSlot(this.outlineHoverA, undefined, undefined, undefined, 0, 0);
    this.updateOutlineSlot(this.outlineHoverB, undefined, undefined, undefined, 0, 0);
    this.updateOutlineSlot(this.ghostDestA, undefined, undefined, undefined, 0, 0);
    this.updateOutlineSlot(this.ghostDestB, undefined, undefined, undefined, 0, 0);
    this.updateOutlineSlot(this.ghostHeld, undefined, undefined, undefined, 0, 0);
  }

  public clear(): void {
    this.hideTargeting();
    for (const s of this.echoSlots) {
      s.active = false;
      s.root.visible = false;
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
