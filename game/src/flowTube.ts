import * as THREE from 'three';

const SIDES = 8;
const RINGS = 28;
const UP = new THREE.Vector3(0, 1, 0);
const RIGHT = new THREE.Vector3(1, 0, 0);

/** A reusable tube around a sampled world-space curve. Vertices stay in a bounded buffer. */
export class FlowTube {
  private readonly position = new Float32Array(RINGS * (SIDES + 1) * 3);
  private readonly uv = new Float32Array(RINGS * (SIDES + 1) * 2);
  private readonly geometry = new THREE.BufferGeometry();
  private readonly material: THREE.ShaderMaterial;
  public readonly mesh: THREE.Mesh;
  private readonly tangent = new THREE.Vector3();
  private readonly axis = new THREE.Vector3();
  private readonly side = new THREE.Vector3();

  constructor(style: 'fire' | 'water' | 'air') {
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.position, 3).setUsage(THREE.DynamicDrawUsage));
    this.geometry.setAttribute('uv', new THREE.BufferAttribute(this.uv, 2).setUsage(THREE.DynamicDrawUsage));
    const indices = [];
    for (let ring = 0; ring < RINGS - 1; ring++) for (let side = 0; side < SIDES; side++) {
      const first = ring * (SIDES + 1) + side;
      const next = first + SIDES + 1;
      indices.push(first, first + 1, next, first + 1, next + 1, next);
    }
    this.geometry.setIndex(indices);
    this.material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: style === 'fire' ? THREE.AdditiveBlending : THREE.NormalBlending,
      uniforms: { clock: { value: 0 }, alpha: { value: .8 }, hue: { value: new THREE.Color() },
        flame: { value: Number(style === 'fire') }, air: { value: Number(style === 'air') }, closed: { value: 0 } },
      vertexShader: `
        varying vec2 flow;
        void main() { flow = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
      `,
      fragmentShader: `
        uniform float clock, alpha, flame, air, closed;
        uniform vec3 hue;
        varying vec2 flow;
        void main() {
          float u = flow.x;
          float t = flow.y * 6.28318;
          float waves = sin(u * 37.0 - clock * 12.0 + sin(t * 3.0 + clock * 4.0) * 1.7);
          float ridges = sin(t * 5.0 + u * 22.0 - clock * 8.0) * .5 + .5;
          float highlight = pow(max(.0, .5 + .5 * waves), 4.0) * (.45 + .55 * ridges);
          float edge = mix(smoothstep(.0, .09, u) * (1.0 - smoothstep(.77, 1.0, u)), 1.0, closed);
          vec3 base = hue * (.66 + flame * .21 + highlight * .38);
          vec3 color = mix(base, vec3(1.0, .94, .81), highlight * (.44 + flame * .48));
          float density = mix(.28 + .56 * highlight, .08 + .22 * highlight, air);
          gl_FragColor = vec4(color, edge * density * alpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = this.mesh.visible = false;
  }

  public update(points: readonly THREE.Vector3[], width: number, clock: number, intensity: number,
    color: number, loop = false): void {
    const count = Math.min(RINGS, points.length + Number(loop));
    this.mesh.visible = count >= 2 && intensity > .02;
    if (!this.mesh.visible) return;
    for (let index = 0; index < count; index++) {
      const point = points[index % points.length];
      const before = points[loop ? (index + points.length - 1) % points.length : Math.max(0, index - 1)];
      const after = points[loop ? (index + 1) % points.length : Math.min(count - 1, index + 1)];
      this.tangent.subVectors(after, before).normalize();
      this.side.crossVectors(this.tangent, Math.abs(this.tangent.y) < .9 ? UP : RIGHT).normalize();
      this.axis.crossVectors(this.side, this.tangent);
      const progress = index / (count - 1);
      const radius = width * (loop ? 1 : .72 + .52 * Math.sin(progress * Math.PI)) *
        (.91 + .09 * Math.sin(progress * 15 - clock * 9));
      for (let side = 0; side <= SIDES; side++) {
        const angle = side / SIDES * Math.PI * 2;
        const x = radius * Math.cos(angle);
        const y = radius * Math.sin(angle);
        const offset = index * (SIDES + 1) + side;
        this.position[offset * 3] = point.x + this.side.x * x + this.axis.x * y;
        this.position[offset * 3 + 1] = point.y + this.side.y * x + this.axis.y * y;
        this.position[offset * 3 + 2] = point.z + this.side.z * x + this.axis.z * y;
        this.uv[offset * 2] = progress;
        this.uv[offset * 2 + 1] = side / SIDES;
      }
    }
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.uv.needsUpdate = true;
    this.geometry.setDrawRange(0, (count - 1) * SIDES * 6);
    this.material.uniforms.clock.value = clock;
    this.material.uniforms.alpha.value = intensity;
    this.material.uniforms.hue.value.setHex(color);
    this.material.uniforms.closed.value = Number(loop);
  }

  public hide(): void {
    this.mesh.visible = false;
  }

  public dispose(): void {
    this.mesh.removeFromParent();
    this.geometry.dispose();
    this.material.dispose();
  }
}
