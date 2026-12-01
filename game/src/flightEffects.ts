import * as THREE from 'three';
import { CONFIG } from './config';
import { FlightEvent, FlightMotion } from './flight';

const wakeCount = 36;
const wakeSections = 4;
const corners = [0, 1, 2, 2, 1, 3];
const up = new THREE.Vector3(0, 1, 0);
const sheetNormal = new THREE.Vector3(0, 0, 1);

export class FlightEffects {
  private readonly wakeGeometry = new THREE.BufferGeometry();
  private readonly positions = new Float32Array(wakeCount * wakeSections * 6 * 3);
  private readonly opacity = new Float32Array(wakeCount * wakeSections * 6);
  private readonly wakeMesh: THREE.Mesh;
  private readonly streaks = Array.from({ length: wakeCount }, () => ({
    origin: new THREE.Vector3(), axis: new THREE.Vector3(), bend: new THREE.Vector3(),
    age: 1, life: 0.4, length: 1, width: 0.03, drift: 0, alpha: 0,
  }));
  private readonly rings: { mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>; age: number; life: number; scale: number; strength: number }[];
  private readonly forward = new THREE.Vector3();
  private readonly side = new THREE.Vector3();
  private readonly lift = new THREE.Vector3();
  private readonly edge = new THREE.Vector3();
  private readonly point = new THREE.Vector3();
  private nextStreak = 0;
  private nextRing = 0;
  private emission = 0;

  constructor(scene: THREE.Scene) {
    this.wakeGeometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
    this.wakeGeometry.setAttribute('alpha', new THREE.BufferAttribute(this.opacity, 1).setUsage(THREE.DynamicDrawUsage));
    const wakeMaterial = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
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
        void main() { gl_FragColor = vec4(1.06, 1.32, 1.48, vAlpha); }
      `,
    });
    this.wakeMesh = new THREE.Mesh(this.wakeGeometry, wakeMaterial);
    this.wakeMesh.frustumCulled = false;
    this.wakeMesh.visible = false;
    scene.add(this.wakeMesh);

    const ringGeometry = new THREE.PlaneGeometry(2, 2);
    this.rings = Array.from({ length: 6 }, () => {
      const material = new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, side: THREE.DoubleSide,
        uniforms: { life: { value: 0 }, strength: { value: 0 } },
        vertexShader: /* glsl */ `
          varying vec2 p;
          void main() {
            p = uv * 2.0 - 1.0;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float life;
          uniform float strength;
          varying vec2 p;
          void main() {
            float angle = atan(p.y, p.x);
            float radius = length(p) + 0.012 * sin(9.0 * angle + life * 5.0);
            vec3 bands = (vec3(radius) - vec3(0.81, 0.76, 0.61)) * vec3(66.0, 21.0, 100.0);
            vec3 curves = exp(-bands * bands);
            float filaments = 0.48 + 0.52 * pow(0.5 + 0.5 * sin(angle * 7.0 + life * 6.0), 2.0);
            float alpha = dot(curves, vec3(0.74, 0.23, 0.18)) * filaments;
            gl_FragColor = vec4(1.12, 1.38, 1.56, alpha * strength * life * life);
          }
        `,
      });
      const mesh = new THREE.Mesh(ringGeometry, material);
      mesh.visible = false;
      scene.add(mesh);
      return { mesh, age: 1, life: 0.5, scale: 1, strength: 1 };
    });
  }

  public burst(event: FlightEvent): void {
    const ring = this.rings[this.nextRing++ % this.rings.length];
    const launch = event.kind === 'boost' || event.kind === 'brake';
    const impact = event.kind === 'impact';
    ring.age = 0;
    ring.life = impact ? 0.32 : event.kind === 'boost' ? 0.41 : 0.54;
    ring.scale = launch ? 3.8 : impact ? 1.65 + 1.45 * event.strength : 2.4 + 1.6 * event.strength;
    ring.strength = launch ? 0.92 * event.strength : 0.38 + event.strength * 0.48;
    ring.mesh.position.copy(event.position).addScaledVector(event.direction, 0.12);
    if (launch) ring.mesh.position.y += 0.94;
    ring.mesh.quaternion.setFromUnitVectors(sheetNormal, event.direction.lengthSq() ? event.direction : up);
  }

  public clear(): void {
    this.emission = 0;
    for (const streak of this.streaks) streak.age = streak.life;
    for (const ring of this.rings) {
      ring.age = ring.life;
      ring.mesh.visible = false;
    }
    this.wakeMesh.visible = false;
  }

  public update(
    dt: number, flight: FlightMotion, feet: THREE.Vector3, camera: THREE.Camera,
    firstPerson: boolean, minimal: boolean
  ): void {
    for (const ring of this.rings) {
      ring.age += dt;
      const progress = Math.min(1, ring.age / ring.life);
      ring.mesh.visible = progress < 1;
      if (!ring.mesh.visible) continue;
      const scale = 0.38 + (1 - Math.pow(1 - progress, 2)) * ring.scale;
      ring.mesh.scale.setScalar(scale);
      ring.mesh.material.uniforms.life.value = 1 - progress;
      ring.mesh.material.uniforms.strength.value = ring.strength;
    }
    const speed = flight.speed;
    if (flight.active && speed > 7) {
      const flow = THREE.MathUtils.smoothstep(speed, 7, CONFIG.flight.boostSpeed);
      this.emission += dt * speed * (minimal ? 0.59 : 1.42);
      this.forward.copy(flight.velocity).normalize();
      this.side.crossVectors(up, this.forward);
      if (this.side.lengthSq() < 0.01) this.side.set(1, 0, 0);
      else this.side.normalize();
      this.lift.crossVectors(this.forward, this.side);
      while (this.emission >= 1) {
        this.emission--;
        const index = this.nextStreak++ % wakeCount;
        const streak = this.streaks[index];
        const turn = index * 2.39996;
        const radius = (firstPerson ? 1.18 : 0.57) + Math.random() * (0.55 + flow * 1.2);
        streak.origin.copy(feet).addScaledVector(this.side, Math.cos(turn) * radius)
          .addScaledVector(this.lift, Math.sin(turn) * radius * 0.68)
          .addScaledVector(this.forward, firstPerson ? 5 + Math.random() * 3 : -0.15 - Math.random() * 1.3);
        streak.origin.y += firstPerson ? 1.33 : 0.95;
        streak.axis.copy(this.forward);
        streak.bend.copy(this.side).multiplyScalar(Math.cos(turn) * (0.09 + flow * 0.22))
          .addScaledVector(this.lift, Math.sin(turn) * 0.24)
          .addScaledVector(flight.acceleration, -0.0024);
        streak.age = 0;
        streak.life = 0.23 + flow * 0.24 + Math.random() * 0.12;
        streak.length = 0.65 + Math.random() * 0.8 + flow * 4.7;
        streak.width = 0.021 + Math.random() * 0.023 + flow * 0.018;
        streak.drift = speed * (firstPerson ? 0.04 : 0.12);
        streak.alpha = 0.27 + 0.33 * flow;
      }
    } else {
      this.emission = 0;
    }

    let vertex = 0;
    for (const streak of this.streaks) {
      streak.age += dt;
      if (streak.age >= streak.life) continue;
      const life = 1 - streak.age / streak.life;
      this.edge.subVectors(camera.position, streak.origin).cross(streak.axis).normalize();
      for (let segment = 0; segment < wakeSections; segment++) {
        for (const corner of corners) {
          const t = (segment + Number(corner >= 2)) / wakeSections;
          const profile = Math.sin(t * Math.PI);
          this.point.copy(streak.origin).addScaledVector(streak.axis, -t * streak.length - streak.drift * streak.age)
            .addScaledVector(streak.bend, t * t * (1 + streak.age * 2))
            .addScaledVector(this.edge, (corner % 2 ? 1 : -1) * streak.width * profile);
          this.point.toArray(this.positions, vertex * 3);
          this.opacity[vertex++] = life * life * profile * streak.alpha;
        }
      }
    }
    this.wakeMesh.visible = vertex > 0;
    this.wakeGeometry.setDrawRange(0, vertex);
    this.wakeGeometry.attributes.position.needsUpdate = true;
    this.wakeGeometry.attributes.alpha.needsUpdate = true;
  }
}
