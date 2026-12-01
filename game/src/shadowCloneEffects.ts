/**
 * Shadow Clones — Visual Effects
 * Manifestation smoke, consciousness pulse, exchange flash, dormancy glow.
 */

import * as THREE from 'three';

// ─── Smoke particle for manifestation ─────────────────────────────────────

interface SmokeParticle {
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  life: number;
  maxLife: number;
  size: number;
}

interface PulseRing {
  position: THREE.Vector3;
  radius: number;
  maxRadius: number;
  life: number;
  maxLife: number;
  mesh: THREE.Mesh;
}

// ─── ShadowCloneEffects ────────────────────────────────────────────────────

export class ShadowCloneEffects {
  private readonly scene: THREE.Scene;
  private readonly smokeMat: THREE.MeshBasicMaterial;
  private readonly smokeMeshes: THREE.InstancedMesh;
  private readonly particles: SmokeParticle[] = [];
  private readonly MAX_PARTICLES = 128;

  private readonly pulseRings: PulseRing[] = [];
  private readonly pulseMat: THREE.MeshBasicMaterial;
  private readonly pulseGeo: THREE.TorusGeometry;

  // World-space markers for each active clone id
  private readonly markers = new Map<number, THREE.Mesh<THREE.OctahedronGeometry, THREE.MeshBasicMaterial>>();
  private readonly markerMat: THREE.MeshBasicMaterial;
  private readonly markerGeo: THREE.OctahedronGeometry;
  private showMarkers = true;
  private clockSec = 0;

  // Active-body highlight ring
  private readonly activePingMesh: THREE.Mesh<THREE.TorusGeometry, THREE.MeshBasicMaterial>;
  private activePingAge = 10;

  constructor(scene: THREE.Scene) {
    this.scene = scene;

    // Smoke instanced mesh
    const sg = new THREE.SphereGeometry(1, 6, 4);
    this.smokeMat = new THREE.MeshBasicMaterial({
      color: 0x1a1a2e,
      transparent: true,
      opacity: 0.6,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.smokeMeshes = new THREE.InstancedMesh(sg, this.smokeMat, this.MAX_PARTICLES);
    this.smokeMeshes.frustumCulled = false;
    this.smokeMeshes.renderOrder = 2;
    scene.add(this.smokeMeshes);

    // Pulse ring geometry
    this.pulseGeo  = new THREE.TorusGeometry(1, 0.06, 6, 24);
    this.pulseMat  = new THREE.MeshBasicMaterial({
      color: 0x8888ff,
      transparent: true,
      opacity: 0.8,
      depthWrite: false,
    });

    // Clone world markers (crisp diamond octahedron)
    this.markerGeo = new THREE.OctahedronGeometry(0.11, 0);
    this.markerMat = new THREE.MeshBasicMaterial({
      color: 0x44aaff,
      transparent: true,
      opacity: 0.75,
      depthWrite: false,
    });

    // Active body ping ring
    const pingGeo = new THREE.TorusGeometry(0.5, 0.04, 6, 20);
    const pingMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    this.activePingMesh = new THREE.Mesh(pingGeo, pingMat);
    this.activePingMesh.rotation.x = Math.PI / 2;
    scene.add(this.activePingMesh);
  }

  // ── Spawn manifestation smoke at world position ──────────────────────────

  public spawnManifestSmoke(pos: THREE.Vector3, scale = 1): void {
    const count = Math.min(18, this.MAX_PARTICLES - this.particles.length);
    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2;
      const r   = Math.random() * 0.6 * scale;
      const vel = new THREE.Vector3(
        Math.cos(ang) * r,
        0.4 + Math.random() * 1.8,
        Math.sin(ang) * r
      );
      this.particles.push({
        position: pos.clone().add(new THREE.Vector3((Math.random() - .5) * .3, 0, (Math.random() - .5) * .3)),
        velocity: vel,
        life: 0,
        maxLife: 0.6 + Math.random() * 0.5,
        size: (0.2 + Math.random() * 0.4) * scale,
      });
    }
  }

  // ── Spawn consciousness pulse ring ───────────────────────────────────────

  public spawnTransferPulse(pos: THREE.Vector3, color = 0x8888ff): void {
    const mat  = this.pulseMat.clone() as THREE.MeshBasicMaterial;
    mat.color.setHex(color);
    const mesh = new THREE.Mesh(this.pulseGeo, mat);
    mesh.position.copy(pos).add(new THREE.Vector3(0, 0.9, 0));
    mesh.rotation.x = Math.PI / 2;
    this.scene.add(mesh);
    this.pulseRings.push({
      position: pos.clone(),
      radius: 0.2,
      maxRadius: 2.5,
      life: 0,
      maxLife: 0.55,
      mesh,
    });
  }

  // ── Spawn dismiss smoke ───────────────────────────────────────────────────

  public spawnDismissSmoke(pos: THREE.Vector3, scale = 1): void {
    this.spawnManifestSmoke(pos, scale);
    // A second darker burst for dismissal
    for (let i = 0; i < 8; i++) {
      const ang = Math.random() * Math.PI * 2;
      const r   = Math.random() * 0.9 * scale;
      this.particles.push({
        position: pos.clone(),
        velocity: new THREE.Vector3(Math.cos(ang) * r, 1.2 + Math.random(), Math.sin(ang) * r),
        life: 0,
        maxLife: 0.9,
        size: (0.3 + Math.random() * 0.5) * scale,
      });
    }
  }

  // ── Active-body ping (plays after a transfer) ─────────────────────────────

  public playActivePing(pos: THREE.Vector3): void {
    this.activePingMesh.position.set(pos.x, pos.y + 0.1, pos.z);
    this.activePingAge = 0;
  }

  // ── World markers ─────────────────────────────────────────────────────────

  public setMarkersVisible(v: boolean): void {
    this.showMarkers = v;
    if (!v) this.clearAllMarkers();
  }

  public updateMarker(
    id: number,
    pos: THREE.Vector3,
    isDormant: boolean,
    isSelected: boolean,
    isReserve = false,
    isDowned = false,
    scale = 1,
    relevant = true,
    reducedMotion = false
  ): void {
    if (!this.showMarkers) return;
    let mesh = this.markers.get(id);
    if (!relevant) {
      if (mesh) mesh.visible = false;
      return;
    }
    if (!mesh) {
      const mat = this.markerMat.clone() as THREE.MeshBasicMaterial;
      mesh = new THREE.Mesh(this.markerGeo, mat);
      this.scene.add(mesh);
      this.markers.set(id, mesh);
    }
    mesh.visible = true;
    const bob = reducedMotion || isDormant || isDowned ? 0 : Math.sin(this.clockSec * 3.2 + id * 1.1) * 0.06;
    mesh.position.set(pos.x, pos.y + 1.35 * scale + bob, pos.z);
    mesh.rotation.y = reducedMotion ? 0 : this.clockSec * (isSelected ? 2.4 : 1.1);
    mesh.scale.setScalar(isSelected ? 1.35 : isReserve ? 1.18 : 1.0);
    const mat = mesh.material;
    mat.color.setHex(
      isDowned ? 0xb85252
      : isSelected ? 0x7ce0ff
      : isReserve ? 0xf5c869
      : isDormant ? 0x4d6b82
      : 0x6f8ba6
    );
    mat.opacity = isDowned ? 0.35 : isDormant ? 0.45 : isSelected ? 0.95 : 0.78;
  }

  public removeMarker(id: number): void {
    const mesh = this.markers.get(id);
    if (!mesh) return;
    mesh.removeFromParent();
    mesh.material.dispose();
    this.markers.delete(id);
  }

  private clearAllMarkers(): void {
    for (const id of this.markers.keys()) this.removeMarker(id);
  }

  // ── Main update ───────────────────────────────────────────────────────────

  public update(dt: number): void {
    this.clockSec += dt;
    // Update smoke particles
    let alive = 0;
    const dummy = new THREE.Object3D();
    this.smokeMeshes.count = 0;

    for (const p of this.particles) {
      p.life += dt;
      if (p.life >= p.maxLife) continue;
      p.position.addScaledVector(p.velocity, dt);
      p.velocity.y -= 1.2 * dt; // slight gravity damping
      const t = p.life / p.maxLife;
      const scale = p.size * (1 + t * 1.5);
      dummy.position.copy(p.position);
      dummy.scale.setScalar(scale);
      dummy.updateMatrix();
      this.smokeMeshes.setMatrixAt(alive, dummy.matrix);
      (this.smokeMat as THREE.MeshBasicMaterial).opacity = 0.55 * (1 - t);
      alive++;
    }
    // Compact
    for (let i = this.particles.length - 1; i >= 0; i--) {
      if (this.particles[i].life >= this.particles[i].maxLife) {
        this.particles.splice(i, 1);
      }
    }
    this.smokeMeshes.count = alive;
    if (alive > 0) this.smokeMeshes.instanceMatrix.needsUpdate = true;

    // Update pulse rings
    for (let i = this.pulseRings.length - 1; i >= 0; i--) {
      const ring = this.pulseRings[i];
      ring.life += dt;
      if (ring.life >= ring.maxLife) {
        ring.mesh.removeFromParent();
        (ring.mesh.material as THREE.MeshBasicMaterial).dispose();
        this.pulseRings.splice(i, 1);
        continue;
      }
      const t = ring.life / ring.maxLife;
      const r = ring.maxRadius * t;
      ring.mesh.scale.setScalar(r);
      (ring.mesh.material as THREE.MeshBasicMaterial).opacity = 0.75 * (1 - t);
    }

    // Active ping ring
    this.activePingAge += dt;
    if (this.activePingAge < 0.6) {
      const t = this.activePingAge / 0.6;
      const sc = 0.5 + t * 1.8;
      this.activePingMesh.scale.setScalar(sc);
      this.activePingMesh.material.opacity = 0.8 * (1 - t);
    } else {
      this.activePingMesh.material.opacity = 0;
    }
  }

  // ── Dispose ───────────────────────────────────────────────────────────────

  public clear(): void {
    this.particles.length = 0;
    for (const ring of this.pulseRings) {
      ring.mesh.removeFromParent();
      (ring.mesh.material as THREE.MeshBasicMaterial).dispose();
    }
    this.pulseRings.length = 0;
    this.clearAllMarkers();
    this.activePingAge = 10;
  }

  public dispose(): void {
    this.clear();
    this.smokeMeshes.removeFromParent();
    this.smokeMeshes.dispose();
    this.smokeMeshes.geometry.dispose();
    this.smokeMat.dispose();
    this.pulseGeo.dispose();
    this.pulseMat.dispose();
    this.markerMat.dispose();
    this.markerGeo.dispose();
    this.activePingMesh.removeFromParent();
    this.activePingMesh.geometry.dispose();
    this.activePingMesh.material.dispose();
  }
}
