import * as THREE from 'three';
import { cloneCharacterModel, LoadedCharacterAssets } from './assetLoader';
import { SorcererCharacter } from './character';
import { CONFIG, SuperSpeedVfxStyle } from './config';
import { SuperSpeedMotion } from './superSpeed';

const STREAK_COUNT = 32;
const STREAK_SECS = 4;
const CORNERS = [0, 1, 2, 2, 1, 3];
const UP = new THREE.Vector3(0, 1, 0);

interface AfterimageSlot {
  pivot: THREE.Group;
  model: THREE.Group;
  root: THREE.Group;
  materials: THREE.MeshBasicMaterial[];
  age: number;
  life: number;
  active: boolean;
}

export class SuperSpeedEffects {
  private readonly scene: THREE.Scene;

  // Tapered Pure Velocity air-slip streaks
  private readonly streakGeom = new THREE.BufferGeometry();
  private readonly streakPos = new Float32Array(STREAK_COUNT * STREAK_SECS * 6 * 3);
  private readonly streakAlpha = new Float32Array(STREAK_COUNT * STREAK_SECS * 6);
  private readonly streakMesh: THREE.Mesh;
  private readonly streaks = Array.from({ length: STREAK_COUNT }, () => ({
    origin: new THREE.Vector3(),
    axis: new THREE.Vector3(),
    bend: new THREE.Vector3(),
    age: 1,
    life: 0.25,
    length: 1,
    width: 0.02,
    drift: 0,
    alpha: 0,
  }));
  private nextStreak = 0;
  private streakEmission = 0;

  // Water-run ripple rings (semantic water footprints only)
  private readonly waterRings: {
    mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
    age: number;
    life: number;
    maxScale: number;
    strength: number;
  }[];
  private nextWaterRing = 0;

  // Threshold / perception air ring
  private readonly pulseRings: {
    mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
    age: number;
    life: number;
    maxScale: number;
    strength: number;
  }[];
  private nextPulseRing = 0;

  // Optional Afterimage pool (lazy allocated only if style === 'afterimages')
  private readonly afterimages: AfterimageSlot[] = [];
  private afterimageAssetRef: LoadedCharacterAssets | null = null;
  private nextAfterimage = 0;
  private afterimageDist = 0;
  private lastAfterimagePos = new THREE.Vector3();
  private hasLastAfterimagePos = false;

  // Optional restrained Lightning arcs (never default)
  private readonly arcLines: {
    line: THREE.Line;
    mat: THREE.LineBasicMaterial;
    positions: Float32Array;
    age: number;
    life: number;
  }[];
  private nextArc = 0;
  private arcEmitAccum = 0;

  private readonly forward = new THREE.Vector3();
  private readonly side = new THREE.Vector3();
  private readonly lift = new THREE.Vector3();
  private readonly edge = new THREE.Vector3();
  private readonly point = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    this.scene = scene;

    this.streakGeom.setAttribute('position', new THREE.BufferAttribute(this.streakPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.streakGeom.setAttribute('alpha', new THREE.BufferAttribute(this.streakAlpha, 1).setUsage(THREE.DynamicDrawUsage));
    const streakMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        attribute float alpha;
        varying float vAlpha;
        void main() {
          vAlpha = alpha;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        varying float vAlpha;
        void main() {
          gl_FragColor = vec4(1.08, 1.32, 1.52, vAlpha);
        }
      `,
    });
    this.streakMesh = new THREE.Mesh(this.streakGeom, streakMat);
    this.streakMesh.frustumCulled = false;
    this.streakMesh.visible = false;
    scene.add(this.streakMesh);

    const ringGeom = new THREE.PlaneGeometry(2, 2);
    this.waterRings = Array.from({ length: 10 }, () => {
      const mat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        uniforms: { uProgress: { value: 0 }, uStrength: { value: 0 } },
        vertexShader: /* glsl */ `
          varying vec2 p;
          void main() {
            p = uv * 2.0 - 1.0;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uProgress;
          uniform float uStrength;
          varying vec2 p;
          void main() {
            float r = length(p);
            if (r > 1.0) discard;
            float ringR = mix(0.24, 0.92, uProgress);
            float outer = exp(-pow((r - ringR) * 14.0, 2.0));
            float inner = exp(-pow((r - ringR * 0.68) * 18.0, 2.0)) * 0.55;
            float alpha = (outer + inner) * (1.0 - uProgress) * (1.0 - uProgress) * uStrength * 0.65;
            if (alpha < 0.01) discard;
            gl_FragColor = vec4(0.88, 0.97, 0.98, alpha);
          }
        `,
      });
      const mesh = new THREE.Mesh(ringGeom, mat);
      mesh.rotation.x = -Math.PI * 0.5;
      mesh.visible = false;
      scene.add(mesh);
      return { mesh, age: 1, life: 0.45, maxScale: 1, strength: 1 };
    });

    this.pulseRings = Array.from({ length: 4 }, () => {
      const mat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        uniforms: { uLife: { value: 0 }, uStrength: { value: 0 } },
        vertexShader: /* glsl */ `
          varying vec2 p;
          void main() {
            p = uv * 2.0 - 1.0;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uLife;
          uniform float uStrength;
          varying vec2 p;
          void main() {
            float r = length(p);
            float band = (r - mix(0.84, 0.35, uLife)) * 22.0;
            float alpha = exp(-band * band) * uLife * uLife * uStrength * 0.68;
            if (alpha < 0.01) discard;
            gl_FragColor = vec4(1.14, 1.36, 1.55, alpha);
          }
        `,
      });
      const mesh = new THREE.Mesh(ringGeom, mat);
      mesh.visible = false;
      scene.add(mesh);
      return { mesh, age: 1, life: 0.3, maxScale: 2, strength: 1 };
    });

    const arcSegs = 8;
    this.arcLines = Array.from({ length: 8 }, () => {
      const positions = new Float32Array(arcSegs * 3);
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage));
      const mat = new THREE.LineBasicMaterial({
        color: 0xf7e9b5,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const line = new THREE.Line(geom, mat);
      line.frustumCulled = false;
      line.visible = false;
      scene.add(line);
      return { line, mat, positions, age: 1, life: 0.14 };
    });
  }

  public spawnWaterRipple(pos: THREE.Vector3, strength: number): void {
    const ring = this.waterRings[this.nextWaterRing++ % this.waterRings.length];
    ring.age = 0;
    ring.life = 0.42 + strength * 0.16;
    ring.maxScale = 0.72 + strength * 0.78;
    ring.strength = strength;
    ring.mesh.position.set(pos.x, CONFIG.world.waterLevel + 0.04, pos.z);
    ring.mesh.visible = true;
  }

  public spawnAirPulse(pos: THREE.Vector3, dir: THREE.Vector3, strength: number): void {
    const ring = this.pulseRings[this.nextPulseRing++ % this.pulseRings.length];
    ring.age = 0;
    ring.life = 0.28;
    ring.maxScale = 1.8 + strength * 1.4;
    ring.strength = strength;
    ring.mesh.position.copy(pos).add(new THREE.Vector3(0, 0.95, 0));
    const axis = dir.lengthSq() > 1e-4 ? dir.clone().normalize() : new THREE.Vector3(0, 0, -1);
    ring.mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), axis);
    ring.mesh.visible = true;
  }

  public clear(): void {
    this.streakEmission = 0;
    this.arcEmitAccum = 0;
    this.hasLastAfterimagePos = false;
    this.afterimageDist = 0;
    for (const s of this.streaks) s.age = s.life;
    this.streakMesh.visible = false;
    for (const r of this.waterRings) {
      r.age = r.life;
      r.mesh.visible = false;
    }
    for (const r of this.pulseRings) {
      r.age = r.life;
      r.mesh.visible = false;
    }
    for (const a of this.arcLines) {
      a.age = a.life;
      a.line.visible = false;
    }
    for (const slot of this.afterimages) {
      slot.active = false;
      slot.root.visible = false;
    }
  }

  private ensureAfterimagePool(assets: LoadedCharacterAssets): void {
    if (this.afterimages.length > 0 && this.afterimageAssetRef === assets) return;
    for (const slot of this.afterimages) {
      this.scene.remove(slot.root);
      for (const m of slot.materials) m.dispose();
    }
    this.afterimages.length = 0;
    this.afterimageAssetRef = assets;

    for (let i = 0; i < 5; i++) {
      const model = cloneCharacterModel(assets.model);
      const materials: THREE.MeshBasicMaterial[] = [];
      const ghostMat = new THREE.MeshBasicMaterial({
        color: 0xaad8ec,
        transparent: true,
        opacity: 0.26,
        depthWrite: false,
      });
      materials.push(ghostMat);
      model.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.castShadow = false;
          obj.receiveShadow = false;
          obj.material = ghostMat;
        }
      });
      const pivot = new THREE.Group();
      pivot.add(model);
      const root = new THREE.Group();
      root.add(pivot);
      root.visible = false;
      this.scene.add(root);
      this.afterimages.push({ pivot, model, root, materials, age: 1, life: 0.19, active: false });
    }
  }

  public update(
    realDt: number,
    worldDt: number,
    ss: SuperSpeedMotion,
    character: SorcererCharacter,
    camera: THREE.Camera,
    firstPerson: boolean,
    style: SuperSpeedVfxStyle,
    intensity: number,
    reducedMotion: boolean
  ): void {
    const scaleFactor = reducedMotion ? 0.28 : intensity;

    // Water ripples advance on world time so slowed world reveals droplets & rings calmly
    for (const ring of this.waterRings) {
      ring.age += worldDt;
      const p = Math.min(1, ring.age / ring.life);
      ring.mesh.visible = p < 1;
      if (!ring.mesh.visible) continue;
      ring.mesh.scale.setScalar(0.32 + p * ring.maxScale);
      ring.mesh.material.uniforms.uProgress.value = p;
      ring.mesh.material.uniforms.uStrength.value = ring.strength * scaleFactor;
    }

    for (const ring of this.pulseRings) {
      ring.age += realDt;
      const p = Math.min(1, ring.age / ring.life);
      ring.mesh.visible = p < 1;
      if (!ring.mesh.visible) continue;
      ring.mesh.scale.setScalar(0.45 + (1 - Math.pow(1 - p, 2)) * ring.maxScale);
      ring.mesh.material.uniforms.uLife.value = 1 - p;
      ring.mesh.material.uniforms.uStrength.value = ring.strength * scaleFactor;
    }

    const speed = ss.totalSpeed;
    const feet = character.root.position;

    // 1. Air velocity streaks (Pure Velocity core visual)
    if (speed > 9 && scaleFactor > 0.05) {
      const flow = THREE.MathUtils.smoothstep(speed, 9, ss.settings.maxSprintSpeed);
      const rateMult = style === 'minimal' ? 0.35 : 1.05;
      this.streakEmission += realDt * speed * rateMult * scaleFactor;
      this.forward.copy(ss.velocity).normalize();
      this.side.crossVectors(UP, this.forward);
      if (this.side.lengthSq() < 0.01) this.side.set(1, 0, 0);
      else this.side.normalize();
      this.lift.crossVectors(this.forward, this.side);

      while (this.streakEmission >= 1) {
        this.streakEmission--;
        const idx = this.nextStreak++ % STREAK_COUNT;
        const streak = this.streaks[idx];
        const turn = idx * 2.39996;
        const radius = (firstPerson ? 1.1 : 0.46) + Math.random() * (0.45 + flow * 0.85);
        streak.origin.copy(feet)
          .addScaledVector(this.side, Math.cos(turn) * radius)
          .addScaledVector(this.lift, Math.sin(turn) * radius * 0.65)
          .addScaledVector(this.forward, firstPerson ? 4.5 + Math.random() * 2.5 : -0.1 - Math.random() * 1.1);
        streak.origin.y += firstPerson ? 1.28 : 0.88;
        streak.axis.copy(this.forward);
        streak.bend.copy(this.side)
          .multiplyScalar(Math.cos(turn) * (0.06 + flow * 0.16))
          .addScaledVector(ss.acceleration, -0.0018);
        streak.age = 0;
        streak.life = 0.18 + flow * 0.16 + Math.random() * 0.08;
        streak.length = 0.55 + Math.random() * 0.6 + flow * 3.4;
        streak.width = 0.014 + Math.random() * 0.015 + flow * 0.012;
        streak.drift = speed * (firstPerson ? 0.03 : 0.1);
        streak.alpha = (0.20 + 0.32 * flow) * scaleFactor;
      }
    } else {
      this.streakEmission = 0;
    }

    let vert = 0;
    for (const streak of this.streaks) {
      streak.age += realDt;
      if (streak.age >= streak.life) continue;
      const life = 1 - streak.age / streak.life;
      this.edge.subVectors(camera.position, streak.origin).cross(streak.axis).normalize();
      for (let s = 0; s < STREAK_SECS; s++) {
        for (const c of CORNERS) {
          const t = (s + Number(c >= 2)) / STREAK_SECS;
          const profile = Math.sin(t * Math.PI);
          this.point.copy(streak.origin)
            .addScaledVector(streak.axis, -t * streak.length - streak.drift * streak.age)
            .addScaledVector(streak.bend, t * t * (1 + streak.age * 2))
            .addScaledVector(this.edge, (c % 2 ? 1 : -1) * streak.width * profile);
          this.point.toArray(this.streakPos, vert * 3);
          this.streakAlpha[vert++] = life * life * profile * streak.alpha;
        }
      }
    }
    this.streakMesh.visible = vert > 0;
    this.streakGeom.setDrawRange(0, vert);
    this.streakGeom.attributes.position.needsUpdate = true;
    this.streakGeom.attributes.alpha.needsUpdate = true;

    // 2. Optional Afterimages (only when style === 'afterimages' and 3rd person)
    if (style === 'afterimages' && !firstPerson && !reducedMotion && speed > 10) {
      this.ensureAfterimagePool(character.getSourceAssets());
      if (!this.hasLastAfterimagePos) {
        this.lastAfterimagePos.copy(feet);
        this.hasLastAfterimagePos = true;
      } else {
        const moved = feet.distanceTo(this.lastAfterimagePos);
        if (moved > 8) {
          // Teleport/reset discontinuity — do not stretch afterimages across gap
          this.lastAfterimagePos.copy(feet);
          this.afterimageDist = 0;
        } else {
          this.afterimageDist += moved;
          this.lastAfterimagePos.copy(feet);
          const spacing = THREE.MathUtils.lerp(1.4, 2.5, THREE.MathUtils.smoothstep(speed, 12, 60));
          if (this.afterimageDist >= spacing) {
            this.afterimageDist = 0;
            const slot = this.afterimages[this.nextAfterimage++ % this.afterimages.length];
            slot.active = true;
            slot.age = 0;
            slot.life = 0.19;
            slot.root.position.copy(character.root.position);
            slot.root.quaternion.copy(character.root.quaternion);
            character.copyVisualPoseTo(slot.model);
            slot.root.visible = true;
          }
        }
      }
    } else {
      this.hasLastAfterimagePos = false;
      this.afterimageDist = 0;
    }

    for (const slot of this.afterimages) {
      if (!slot.active) continue;
      slot.age += realDt;
      const p = slot.age / slot.life;
      if (p >= 1) {
        slot.active = false;
        slot.root.visible = false;
        continue;
      }
      slot.materials[0].opacity = (1 - p) * (1 - p) * 0.28 * scaleFactor;
    }

    // 3. Optional restrained Lightning arcs (never default)
    if (style === 'lightning' && !reducedMotion && speed > 14) {
      this.arcEmitAccum += realDt * (8 + speed * 0.28) * scaleFactor;
      while (this.arcEmitAccum >= 1) {
        this.arcEmitAccum--;
        const arc = this.arcLines[this.nextArc++ % this.arcLines.length];
        arc.age = 0;
        arc.life = 0.09 + Math.random() * 0.05;
        const pArr = arc.positions;
        const segs = pArr.length / 3;
        const base = feet.clone().add(new THREE.Vector3((Math.random() - 0.5) * 0.6, 0.25 + Math.random() * 1.1, (Math.random() - 0.5) * 0.6));
        const dir = ss.velocity.clone().normalize().negate();
        for (let i = 0; i < segs; i++) {
          const t = i / (segs - 1);
          const jitter = i === 0 ? 0 : 0.16 * Math.sin(t * Math.PI);
          pArr[i * 3] = base.x + dir.x * t * 1.8 + (Math.random() - 0.5) * jitter;
          pArr[i * 3 + 1] = base.y + dir.y * t * 1.8 + (Math.random() - 0.5) * jitter;
          pArr[i * 3 + 2] = base.z + dir.z * t * 1.8 + (Math.random() - 0.5) * jitter;
        }
        arc.line.geometry.attributes.position.needsUpdate = true;
        arc.line.visible = true;
      }
    } else {
      this.arcEmitAccum = 0;
    }

    for (const arc of this.arcLines) {
      if (!arc.line.visible) continue;
      arc.age += realDt;
      const p = arc.age / arc.life;
      if (p >= 1) {
        arc.line.visible = false;
        continue;
      }
      arc.mat.opacity = (1 - p) * 0.72 * scaleFactor;
    }
  }
}
