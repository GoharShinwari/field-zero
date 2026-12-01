import * as THREE from 'three';
import { VisualAssembly } from './meshSlicer';

interface PulseRing {
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  active: boolean;
  age: number;
  life: number;
  startR: number;
  endR: number;
}

const RING_VERT = /* glsl */ `
  varying vec2 vP;
  void main() {
    vP = uv * 2.0 - 1.0;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const RING_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uProgress;
  uniform float uIntensity;
  varying vec2 vP;

  void main() {
    float r = length(vP);
    if (r > 1.0) discard;
    float ang = atan(vP.y, vP.x);
    float ringPos = 0.72;
    float harmonic = 0.82 + 0.18 * sin(ang * 8.0 + uProgress * 10.0);
    float band = exp(-pow((r - ringPos) * 22.0, 2.0)) * harmonic;
    float inner = exp(-pow((r - ringPos * 0.60) * 28.0, 2.0)) * 0.52;
    float outerRipple = exp(-pow((r - min(0.95, ringPos * 1.18)) * 32.0, 2.0)) * 0.35;
    float fade = (1.0 - uProgress) * smoothstep(0.0, 0.12, uProgress + 0.05);
    float alpha = (band + inner + outerRipple) * fade * uIntensity;
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(uColor * (1.42 + band * 0.35), alpha);
  }
`;

function buildAssemblyOutline(assembly: VisualAssembly, color: number, opacity: number): THREE.LineSegments {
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
  lines.renderOrder = 5;
  return lines;
}

export class SizeEffects {
  private readonly scene: THREE.Scene;
  private readonly rings: PulseRing[] = [];
  private nextRing = 0;

  private hoverOutline: THREE.LineSegments | null = null;
  private hoverOutlineKey = '';

  private blockedOutline: THREE.LineSegments | null = null;
  private blockedOutlineKey = '';

  private readonly selfBlockedMesh: THREE.Mesh;

  constructor(scene: THREE.Scene) {
    this.scene = scene;

    const quad = new THREE.PlaneGeometry(2, 2);
    for (let i = 0; i < 8; i++) {
      const mat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uColor: { value: new THREE.Color(0xe9bc98) },
          uProgress: { value: 0 },
          uIntensity: { value: 0.9 },
        },
        vertexShader: RING_VERT,
        fragmentShader: RING_FRAG,
      });
      const mesh = new THREE.Mesh(quad, mat);
      mesh.rotation.x = -Math.PI * 0.5;
      mesh.renderOrder = 4;
      mesh.visible = false;
      scene.add(mesh);
      this.rings.push({ mesh, active: false, age: 1, life: 0.25, startR: 0.5, endR: 1.5 });
    }

    const capGeom = new THREE.CapsuleGeometry(0.32, 1.08, 6, 12);
    const capMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      vertexShader: /* glsl */ `
        varying vec3 vNormal;
        varying vec3 vView;
        varying float vHeight;
        void main() {
          vec4 viewPosition = modelViewMatrix * vec4(position, 1.0);
          vNormal = normalize(normalMatrix * normal);
          vView = -viewPosition.xyz;
          vHeight = position.y;
          gl_Position = projectionMatrix * viewPosition;
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec3 vNormal;
        varying vec3 vView;
        varying float vHeight;
        void main() {
          float rim = pow(1.0 - max(0.0, dot(normalize(vNormal), normalize(vView))), 2.2);
          float band = 1.0 - smoothstep(0.012, 0.045, abs(abs(vHeight) - 0.50));
          gl_FragColor = vec4(1.0, 0.47 + 0.23 * rim, 0.29, 0.035 + rim * 0.54 + band * 0.13);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    this.selfBlockedMesh = new THREE.Mesh(capGeom, capMat);
    this.selfBlockedMesh.visible = false;
    this.selfBlockedMesh.renderOrder = 5;
    scene.add(this.selfBlockedMesh);
  }

  public spawnPulse(
    center: THREE.Vector3,
    radius: number,
    kind: 'grow' | 'shrink' | 'restore' | 'blocked',
    intensity: number,
    reducedEffects: boolean
  ): void {
    if (reducedEffects) return;
    const slot = this.rings[this.nextRing];
    this.nextRing = (this.nextRing + 1) % this.rings.length;

    slot.active = true;
    slot.age = 0;
    slot.life = kind === 'blocked' ? 0.22 : 0.28;
    const baseR = Math.max(0.35, radius);
    if (kind === 'grow') {
      slot.startR = baseR * 0.72;
      slot.endR = baseR * 1.45;
      slot.mesh.material.uniforms.uColor.value.setHex(0xf0bc7a);
    } else if (kind === 'shrink') {
      slot.startR = baseR * 1.45;
      slot.endR = baseR * 0.65;
      slot.mesh.material.uniforms.uColor.value.setHex(0x6bd5e8);
    } else if (kind === 'restore') {
      slot.startR = baseR * 0.85;
      slot.endR = baseR * 1.28;
      slot.mesh.material.uniforms.uColor.value.setHex(0xf2e7cf);
    } else {
      slot.startR = baseR * 0.95;
      slot.endR = baseR * 1.15;
      slot.mesh.material.uniforms.uColor.value.setHex(0xee6c5a);
    }

    slot.mesh.material.uniforms.uIntensity.value = intensity;
    slot.mesh.position.copy(center);
    slot.mesh.scale.setScalar(slot.startR);
    slot.mesh.visible = true;
  }

  public syncPreviews(args: {
    hoverEntity?: {
      id: number;
      generation: number;
      scale: number;
      assembly: VisualAssembly;
      pos: THREE.Vector3;
      quat: THREE.Quaternion;
      tone: 'ready' | 'grow' | 'shrink' | 'blocked';
    } | null;
    blockedObject?: {
      id: number;
      generation: number;
      assembly: VisualAssembly;
      pos: THREE.Vector3;
      quat: THREE.Quaternion;
      ratio: number;
    } | null;
    blockedSelf?: {
      center: THREE.Vector3;
      scale: number;
    } | null;
  }): void {
    if (args.hoverEntity) {
      const h = args.hoverEntity;
      const key = `${h.id}:${h.generation}:${h.scale.toFixed(3)}`;
      if (this.hoverOutlineKey !== key) {
        this.clearHover();
        this.hoverOutline = buildAssemblyOutline(h.assembly, 0xe9bc98, 0.72);
        this.hoverOutlineKey = key;
        this.scene.add(this.hoverOutline);
      }
      if (this.hoverOutline) {
        const mat = this.hoverOutline.material as THREE.LineBasicMaterial;
        mat.color.setHex(
          h.tone === 'grow'
            ? 0xf4c37d
            : h.tone === 'shrink'
              ? 0x72d8eb
              : h.tone === 'blocked'
                ? 0xf07864
                : 0xe9bc98
        );
        this.hoverOutline.position.copy(h.pos);
        this.hoverOutline.quaternion.copy(h.quat);
        this.hoverOutline.visible = true;
      }
    } else if (this.hoverOutline) {
      this.hoverOutline.visible = false;
    }

    if (args.blockedObject) {
      const b = args.blockedObject;
      const key = `${b.id}:${b.generation}`;
      if (this.blockedOutlineKey !== key) {
        this.clearBlockedObj();
        this.blockedOutline = buildAssemblyOutline(b.assembly, 0xee6c5a, 0.55);
        this.blockedOutlineKey = key;
        this.scene.add(this.blockedOutline);
      }
      if (this.blockedOutline) {
        this.blockedOutline.position.copy(b.pos);
        this.blockedOutline.quaternion.copy(b.quat);
        this.blockedOutline.scale.setScalar(b.ratio);
        this.blockedOutline.visible = true;
      }
    } else if (this.blockedOutline) {
      this.blockedOutline.visible = false;
    }

    if (args.blockedSelf) {
      this.selfBlockedMesh.position.copy(args.blockedSelf.center);
      this.selfBlockedMesh.scale.setScalar(args.blockedSelf.scale);
      this.selfBlockedMesh.visible = true;
    } else {
      this.selfBlockedMesh.visible = false;
    }
  }

  public update(dt: number): void {
    for (const r of this.rings) {
      if (!r.active) continue;
      r.age += dt;
      if (r.age >= r.life) {
        r.active = false;
        r.mesh.visible = false;
        continue;
      }
      const p = r.age / r.life;
      const s = THREE.MathUtils.lerp(r.startR, r.endR, 1 - Math.pow(1 - p, 2));
      r.mesh.scale.setScalar(s);
      r.mesh.material.uniforms.uProgress.value = p;
    }
  }

  private clearHover(): void {
    if (this.hoverOutline) {
      this.hoverOutline.removeFromParent();
      this.hoverOutline.geometry.dispose();
      (this.hoverOutline.material as THREE.Material).dispose();
      this.hoverOutline = null;
      this.hoverOutlineKey = '';
    }
  }

  private clearBlockedObj(): void {
    if (this.blockedOutline) {
      this.blockedOutline.removeFromParent();
      this.blockedOutline.geometry.dispose();
      (this.blockedOutline.material as THREE.Material).dispose();
      this.blockedOutline = null;
      this.blockedOutlineKey = '';
    }
  }

  public clear(): void {
    this.clearHover();
    this.clearBlockedObj();
    this.selfBlockedMesh.visible = false;
    for (const r of this.rings) {
      r.active = false;
      r.mesh.visible = false;
    }
  }
}
