import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { CONFIG, PhaseSettings } from './config';
import { phaseTerrainHeight, phaseUpright } from './phaseGeometry';
import { PhysicsRegistry } from './physics';
import { PlayerController, PhaseState } from './player';
import { getTerrainHeight } from './terrain';

interface MaterialBinding {
  mesh: THREE.Mesh;
  original: THREE.Material | THREE.Material[];
  variant: THREE.Material | THREE.Material[];
  shadow: boolean;
}

class SpectralMaterials {
  private readonly variants = new Map<THREE.Material, THREE.Material>();
  private readonly active = new Map<THREE.Object3D, MaterialBinding[]>();
  public readonly color = new THREE.Color();
  public readonly lens = new THREE.Vector3();
  public readonly subject = new THREE.Vector3();
  public readonly strength = { value: 0 };
  public readonly front = { value: -1000 };

  constructor(private readonly cutaway = false, private readonly viewmodel = false) {}

  private variant(original: THREE.Material): THREE.Material {
    const existing = this.variants.get(original);
    if (existing) return existing;
    const material = original.clone();
    const originalCompile = original.onBeforeCompile;
    const key = original.customProgramCacheKey();
    material.customProgramCacheKey = () => `${key}/phase/${this.cutaway}/${this.viewmodel}`;
    material.onBeforeCompile = (shader, renderer) => {
      originalCompile.call(material, shader, renderer);
      shader.uniforms.spectralColor = { value: this.color };
      shader.uniforms.spectralLens = { value: this.lens };
      shader.uniforms.spectralSubject = { value: this.subject };
      shader.uniforms.spectralStrength = this.strength;
      shader.uniforms.spectralFront = this.front;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 spectralWorld;')
        .replace('#include <project_vertex>', '#include <project_vertex>\nspectralWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
          varying vec3 spectralWorld;
          uniform vec3 spectralColor, spectralLens, spectralSubject;
          uniform float spectralStrength, spectralFront;
          float spectralGrain() {
            return fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715))));
          }`)
        .replace('#include <dithering_fragment>', `#include <dithering_fragment>
          ${this.cutaway ? `
            vec3 path = spectralSubject - spectralLens;
            float along = clamp(dot(spectralWorld - spectralLens, path) / max(0.01, dot(path, path)), 0.0, 1.0);
            float dist = length(spectralWorld - (spectralLens + path * along));
            float fade = (1.0 - smoothstep(0.52, 2.3, dist)) * spectralStrength;
            if (spectralGrain() < fade) discard;
            gl_FragColor.rgb = mix(gl_FragColor.rgb, spectralColor, fade * 0.55);
          ` : `
            vec3 normalAtPixel = normalize(cross(dFdx(spectralWorld), dFdy(spectralWorld)));
            float rim = pow(1.0 - abs(dot(normalAtPixel, normalize(cameraPosition - spectralWorld))), 2.2);
            float front = exp(-abs(spectralWorld.y - spectralFront) * ${this.viewmodel ? '19.0' : '11.0'});
            float ripple = 0.5 + 0.5 * sin(spectralWorld.y * 16.0 - spectralFront * 9.0);
            if (spectralGrain() < spectralStrength * (1.0 - rim) * ${this.viewmodel ? '0.10' : '0.32'}) discard;
            gl_FragColor.rgb = mix(gl_FragColor.rgb, spectralColor * (1.12 + 0.35 * rim + 0.25 * ripple),
              clamp(spectralStrength * (0.26 + rim * 0.72 + front * 0.72), 0.0, 0.96));
          `}
        `);
    };
    this.variants.set(original, material);
    return material;
  }

  public show(roots: ReadonlySet<THREE.Object3D>): void {
    for (const [root, bindings] of this.active) {
      if (roots.has(root)) continue;
      for (const { mesh, original, variant, shadow } of bindings) {
        if (mesh.material === variant) mesh.material = original;
        mesh.castShadow = shadow;
      }
      this.active.delete(root);
    }
    for (const root of roots) {
      if (this.active.has(root)) continue;
      const bindings: MaterialBinding[] = [];
      root.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (!mesh.isMesh || (mesh as THREE.InstancedMesh).isInstancedMesh) return;
        const original = mesh.material;
        const variant = Array.isArray(original) ? original.map((value) => this.variant(value)) : this.variant(original);
        bindings.push({ mesh, original, variant, shadow: mesh.castShadow });
        mesh.material = variant;
        if (!this.cutaway) mesh.castShadow = false;
      });
      this.active.set(root, bindings);
    }
    if (this.variants.size > 64) {
      const inUse = new Set([...this.active.values()].flatMap((bindings) =>
        bindings.flatMap(({ variant }) => variant)));
      for (const [original, variant] of this.variants) {
        if (inUse.has(variant)) continue;
        variant.dispose();
        this.variants.delete(original);
      }
    }
  }

  public clear(): void {
    this.show(new Set());
    for (const variant of this.variants.values()) variant.dispose();
    this.variants.clear();
  }
}

export class SpectralEffects {
  private readonly body = new SpectralMaterials();
  private readonly held = new SpectralMaterials();
  private readonly hands = new SpectralMaterials(false, true);
  private readonly cutaway = new SpectralMaterials(true);
  private readonly originalBackground: THREE.Scene['background'];
  private readonly originalFog: THREE.Scene['fog'];
  private readonly originalSkyVisibility: boolean;
  private readonly undergroundBackground = new THREE.Color('#213135');
  private readonly undergroundFog = new THREE.Fog('#213135', 8, 28);
  private readonly survey = new THREE.Group();
  private readonly terrainLines: THREE.LineSegments;
  private readonly datum: THREE.GridHelper;
  private readonly ascent: THREE.ArrowHelper;
  private readonly pulseGeometry = new THREE.RingGeometry(0.87, 1, 56);
  private readonly pulses: { mesh: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>; age: number; cross: boolean }[] = [];
  private readonly moteOrigin = new THREE.Vector3();
  private readonly motes: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private moteAge = 1;
  private readonly nearCamera = new RAPIER.Ball(0.78);
  private readonly ownerRoots = new Set<THREE.Object3D>();
  private readonly worldRoots = new Set<THREE.Object3D>();
  private markedX = Infinity;
  private markedZ = Infinity;
  private sampleTimer = 0;
  private crossingHandle?: number;
  private crossingCooldown = 0;
  private sweep = 1;
  private blend = 0;
  public depth = 0;
  public subsurfaceView = false;
  public heading = '';

  constructor(
    private readonly scene: THREE.Scene,
    private readonly physics: PhysicsRegistry,
    private readonly viewmodel: THREE.Scene,
    private readonly sky: THREE.Mesh,
  ) {
    this.originalBackground = scene.background;
    this.originalFog = scene.fog;
    this.originalSkyVisibility = sky.visible;
    this.cutaway.color.set('#86d9dc');
    // A small sampled surface chart plus an independent horizontal datum for forward visibility.
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(17 * 16 * 2 * 2 * 3), 3));
    this.terrainLines = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({
      color: '#89e3df', transparent: true, opacity: 0.48, depthWrite: false, fog: false,
    }));
    this.terrainLines.frustumCulled = false;
    this.datum = new THREE.GridHelper(24, 12, '#80d8da', '#478692');
    this.datum.material.transparent = true;
    this.datum.material.opacity = 0.38;
    this.datum.material.depthWrite = false;
    this.datum.material.fog = false;
    this.ascent = new THREE.ArrowHelper(new THREE.Vector3(0, 1, 0), new THREE.Vector3(), 4, 0xb5f6e8, 0.7, 0.38);
    this.survey.add(this.terrainLines, this.datum, this.ascent);
    this.survey.visible = false;
    scene.add(this.survey);
    const moteGeometry = new THREE.BufferGeometry();
    moteGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(24 * 3), 3));
    this.motes = new THREE.Points(moteGeometry, new THREE.ShaderMaterial({
      uniforms: { tint: { value: new THREE.Color('#baf3e9') }, opacity: { value: 0 } },
      vertexShader: `
        void main() {
          vec4 viewPosition = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = clamp(35.0 / max(1.0, -viewPosition.z), 2.0, 10.0);
          gl_Position = projectionMatrix * viewPosition;
        }`,
      fragmentShader: `
        uniform vec3 tint;
        uniform float opacity;
        void main() {
          float light = 1.0 - smoothstep(0.0, 0.5, length(gl_PointCoord - 0.5));
          gl_FragColor = vec4(tint, light * light * opacity);
          #include <colorspace_fragment>
        }`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    this.motes.frustumCulled = false;
    this.motes.visible = false;
    scene.add(this.motes);
    for (let i = 0; i < 6; i++) {
      const mesh = new THREE.Mesh(this.pulseGeometry, new THREE.MeshBasicMaterial({
        color: '#9bf7ed', transparent: true, opacity: 0, side: THREE.DoubleSide,
        depthWrite: false, blending: THREE.AdditiveBlending,
      }));
      mesh.visible = false;
      scene.add(mesh);
      this.pulses.push({ mesh, age: 1, cross: false });
    }
  }

  public pulse(state: PhaseState, position: THREE.Vector3, reduced: boolean): void {
    this.sweep = reduced ? 1 : 0;
    if (!reduced) {
      const color = state === 'embedded' ? '#ffc790' : '#9bf7ed';
      this.ring(position, new THREE.Vector3(0, 1, 0), color, false);
      this.moteOrigin.copy(position);
      this.motes.material.uniforms.tint.value.set(color);
      this.moteAge = 0;
    }
  }

  private ring(position: THREE.Vector3, normal: THREE.Vector3, color: string, cross: boolean): void {
    const pulse = this.pulses.reduce((oldest, current) => current.age > oldest.age ? current : oldest);
    pulse.age = 0;
    pulse.cross = cross;
    pulse.mesh.position.copy(position).addScaledVector(normal, 0.045);
    pulse.mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
    pulse.mesh.material.color.set(color);
  }

  public update(
    dt: number, player: PlayerController, heldRoot: THREE.Object3D | undefined, heldBody: RAPIER.RigidBody | undefined,
    settings: PhaseSettings, reduced: boolean
  ): boolean {
    const state = player.phaseState;
    const center = player.getCenterPos();
    const feet = player.getFeetPosition();
    const lens = player.camera.position;
    const eye = player.getPosition();
    const phased = state !== 'solid';
    const surface = phased ? phaseTerrainHeight(this.physics, eye.x, eye.z) : eye.y;
    this.depth = phased ? Math.max(0, surface - feet.y) : 0;
    this.heading = ['N', 'NW', 'W', 'SW', 'S', 'SE', 'E', 'NE'][
      ((Math.round(player.yaw / (Math.PI / 4)) % 8) + 8) % 8
    ];
    this.subsurfaceView = phased && (surface - eye.y > 0.08 || lens.y < phaseTerrainHeight(this.physics, lens.x, lens.z) - 0.12);
    this.scene.background = this.subsurfaceView ? this.undergroundBackground : this.originalBackground;
    this.scene.fog = this.subsurfaceView ? this.undergroundFog : this.originalFog;
    this.sky.visible = this.originalSkyVisibility && !this.subsurfaceView;
    this.survey.visible = this.subsurfaceView;
    if (this.subsurfaceView) this.updateSurvey(player, feet, lens, settings.vision);

    const tint = state === 'embedded' ? '#ffc996' : state === 'full' ? '#a6fff0' : '#c4f9f1';
    this.sweep = Math.min(1, this.sweep + dt / 0.19);
    const target = phased ? (state === 'full' ? 1 : 0.75) * settings.effects : 0;
    this.blend = reduced ? target : THREE.MathUtils.damp(this.blend, target, 32, dt);
    for (const layer of [this.body, this.held, this.hands]) {
      if (phased) layer.color.set(tint);
      layer.strength.value = this.blend * (layer === this.held ? 0.72 : 1);
      layer.front.value = this.sweep >= 1 ? -1000
        : layer === this.hands ? THREE.MathUtils.lerp(-0.65, 0.25, this.sweep)
          : feet.y + this.sweep * 2.05;
    }
    this.ownerRoots.clear();
    if (this.blend > 0.008) this.ownerRoots.add(player.character.root);
    this.body.show(this.ownerRoots);
    this.ownerRoots.clear();
    if (this.blend > 0.008 && heldRoot) this.ownerRoots.add(heldRoot);
    this.held.show(this.ownerRoots);
    this.ownerRoots.clear();
    if (this.blend > 0.008 && player.viewMode === 'first' && !heldRoot) this.ownerRoots.add(this.viewmodel);
    this.hands.show(this.ownerRoots);

    // Registry-owned pieces near the lens and sightline use a local stippled cutaway.
    this.worldRoots.clear();
    const world = this.physics.world;
    const collider = player.getCollider();
    const ownBody = player.getBody();
    const filters = RAPIER.QueryFilterFlags.EXCLUDE_SENSORS;
    const isWorld = (col: RAPIER.Collider) => !this.physics.isTerrain(col)
      && (heldBody === undefined || col.parent()?.handle !== heldBody.handle);
    const subject = this.cutaway.subject.copy(eye);
    if (player.viewMode === 'first') subject.addScaledVector(player.getForwardVector(), 1.45);
    if (phased && settings.vision) {
      const addVisual = (col: RAPIER.Collider) => {
        const mesh = this.physics.getPhaseVisual(col);
        if (mesh) this.worldRoots.add(mesh);
        return this.worldRoots.size < 6;
      };
      world.intersectionsWithShape(lens, phaseUpright, this.nearCamera, addVisual,
        filters, undefined, collider, ownBody, isWorld);
      const dir = subject.clone().sub(lens);
      const distance = Math.min(8, dir.length());
      if (distance > 0.01 && this.worldRoots.size < 6) {
        world.intersectionsWithRay(new RAPIER.Ray(lens, dir.normalize()), distance, true,
          (hit) => addVisual(hit.collider), filters, undefined, collider, ownBody, isWorld);
      }
      this.cutaway.lens.copy(lens);
      this.cutaway.strength.value = this.subsurfaceView ? 0.96 : 0.89;
    }
    this.cutaway.show(this.worldRoots);

    let crossing = false;
    this.sampleTimer -= dt;
    this.crossingCooldown -= dt;
    if (phased && state !== 'embedded' && this.sampleTimer <= 0) {
      this.sampleTimer = 0.05;
      const hit = world.intersectionWithShape(center, phaseUpright, collider.shape,
        filters, undefined, collider, ownBody, isWorld);
      if (hit && hit.handle !== this.crossingHandle && this.crossingCooldown <= 0) {
        const contact = hit.contactShape(collider.shape, center, phaseUpright, 0);
        if (contact && contact.distance < -0.03) {
          this.crossingHandle = hit.handle;
          this.crossingCooldown = 0.28;
          crossing = true;
          if (!reduced) this.ring(new THREE.Vector3().copy(contact.point1),
            new THREE.Vector3().copy(contact.normal1), '#9bf7ed', true);
        }
      } else if (!hit) this.crossingHandle = undefined;
    } else if (!phased) {
      this.crossingHandle = undefined;
    }
    for (const pulse of this.pulses) {
      pulse.age += dt / (pulse.cross ? 0.43 : 0.48);
      const t = Math.min(1, pulse.age);
      pulse.mesh.visible = t < 1 && !reduced && settings.effects > 0;
      pulse.mesh.material.opacity = (1 - t) ** 2 * settings.effects * (pulse.cross ? 0.48 : 0.72);
      pulse.mesh.scale.setScalar(THREE.MathUtils.lerp(pulse.cross ? 0.22 : 0.28, pulse.cross ? 1.1 : 1.45, t));
    }
    this.moteAge += dt / 0.53;
    this.motes.visible = this.moteAge < 1 && !reduced && settings.effects > 0;
    if (this.motes.visible) {
      const points = this.motes.geometry.getAttribute('position');
      this.motes.position.copy(this.moteOrigin);
      for (let i = 0; i < points.count; i++) {
        const angle = i * 2.39996 + this.moteAge * 0.5;
        const fraction = i / points.count;
        const radius = 0.26 + this.moteAge * (0.5 + 0.3 * Math.sin(i));
        points.setXYZ(i, Math.cos(angle) * radius, (fraction - 0.5) * 1.55 + this.moteAge * 0.55, Math.sin(angle) * radius);
      }
      points.needsUpdate = true;
      this.motes.material.uniforms.opacity.value = (1 - this.moteAge) ** 2 * settings.effects * 0.7;
    }
    return crossing;
  }

  private updateSurvey(player: PlayerController, feet: THREE.Vector3, lens: THREE.Vector3, detailed: boolean): void {
    const x = Math.round(feet.x / 3) * 3;
    const z = Math.round(feet.z / 3) * 3;
    this.terrainLines.visible = detailed;
    if (detailed && (x !== this.markedX || z !== this.markedZ)) {
      this.markedX = x;
      this.markedZ = z;
      const positions = this.terrainLines.geometry.getAttribute('position');
      let count = 0;
      const add = (px: number, pz: number) => {
        const edge = CONFIG.world.halfSize;
        const sampleX = THREE.MathUtils.clamp(px, -edge, edge);
        const sampleZ = THREE.MathUtils.clamp(pz, -edge, edge);
        positions.setXYZ(count++, sampleX, getTerrainHeight(sampleX, sampleZ) + 0.09, sampleZ);
      };
      for (let i = -8; i <= 8; i += 2) {
        for (let j = -8; j < 8; j++) {
          add(x + i * 1.5, z + j * 1.5);
          add(x + i * 1.5, z + (j + 1) * 1.5);
          add(x + j * 1.5, z + i * 1.5);
          add(x + (j + 1) * 1.5, z + i * 1.5);
        }
      }
      this.terrainLines.geometry.setDrawRange(0,count);
      positions.needsUpdate = true;
    }
    this.datum.position.set(x, Math.min(feet.y, lens.y - 0.52) - 0.38, z);
    const direction = player.getForwardVector().setY(0).normalize();
    this.ascent.position.copy(lens).addScaledVector(direction, 5).add(new THREE.Vector3(0, -0.65, 0));
    this.ascent.setLength(Math.min(4.2, Math.max(0.8, this.depth)), 0.55, 0.28);
  }

  public clear(): void {
    this.body.clear();
    this.held.clear();
    this.hands.clear();
    this.cutaway.clear();
    this.scene.background = this.originalBackground;
    this.scene.fog = this.originalFog;
    this.sky.visible = this.originalSkyVisibility;
    this.survey.visible = false;
    this.motes.visible = false;
    this.moteAge = 1;
    for (const pulse of this.pulses) {
      pulse.age = 1;
      pulse.mesh.visible = false;
    }
    this.blend = 0;
    this.sweep = 1;
    this.depth = 0;
    this.subsurfaceView = false;
    this.crossingCooldown = 0;
    this.sampleTimer = 0;
    this.crossingHandle = undefined;
  }
}
