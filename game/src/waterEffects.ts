import * as THREE from 'three';
import { FlowTube } from './flowTube';

interface DropletParticle {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  age: number;
  life: number;
  startScale: number;
  gravityScale: number;
}

interface WhipArcVisual {
  mesh: THREE.Mesh;
  foamMesh: THREE.Mesh;
  age: number;
  life: number;
}

export interface WaveRenderState {
  origin: THREE.Vector3;
  forward: THREE.Vector3;
  width: number;
  height: number;
  progress: number;
}

const RIBBON_SEGMENTS = 24;
const WHIP_SEGMENTS = 18;
const WAVE_SEGMENTS = 14;

export class WaterEffects {
  private scene: THREE.Scene;
  private effectIntensity = 0.9;
  private clock = 0;
  private readonly controlTube = new FlowTube('water');
  private readonly controlSphere = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 18), new THREE.MeshPhysicalMaterial({
    color: 0x5dbde4, emissive: 0x10435b, emissiveIntensity: .55,
    roughness: .11, metalness: .17, clearcoat: .9, transparent: true, opacity: .64, depthWrite: false,
  }));

  // Coherent held water ribbon around hands / stance
  private heldGroup = new THREE.Group();
  private heldCoreMesh: THREE.Mesh;
  private heldFoamMesh: THREE.Mesh;
  private heldCoreMat: THREE.MeshStandardMaterial;
  private heldFoamMat: THREE.MeshBasicMaterial;
  private heldSegPoints: THREE.Vector3[] = [];

  // Draw stream from river/puddle to held ribbon
  private drawMesh: THREE.Mesh;
  private drawMat: THREE.MeshBasicMaterial;
  private drawPosAttr: THREE.BufferAttribute;

  // Sustained jet beam (clipped strictly to blocker hitDist)
  private jetGroup = new THREE.Group();
  private jetCoreMesh: THREE.Mesh;
  private jetFoamMesh: THREE.Mesh;
  private jetImpactRing: THREE.Mesh;
  private jetMat: THREE.MeshBasicMaterial;
  private jetFoamMat: THREE.MeshBasicMaterial;

  // Target source reticle & freeze preview
  private sourceRing: THREE.Mesh;
  private sourceRingMat: THREE.MeshBasicMaterial;
  private freezePreview: THREE.Mesh;
  private freezePreviewMat: THREE.MeshBasicMaterial;
  private freezeWire: THREE.LineSegments;
  private freezeWireMat: THREE.LineBasicMaterial;
  private waveAimGuide: THREE.Mesh;
  private waveAimMat: THREE.MeshBasicMaterial;

  // Pooled active traveling wave crests
  private waveMeshes: { group: THREE.Group; body: THREE.Mesh; crest: THREE.Mesh; bodyMat: THREE.MeshStandardMaterial; crestMat: THREE.MeshBasicMaterial }[] = [];

  // Ephemeral whip arcs & water/frost droplets
  private whips: WhipArcVisual[] = [];
  private droplets: DropletParticle[] = [];
  private dropletGeom = new THREE.SphereGeometry(0.06, 6, 5);
  private dropMatWater = new THREE.MeshBasicMaterial({
    color: 0x90e8ff,
    transparent: true,
    opacity: 0.78,
    depthWrite: false,
  });
  private dropMatFoam = new THREE.MeshBasicMaterial({
    color: 0xeffbff,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
  });
  private dropMatFrost = new THREE.MeshBasicMaterial({
    color: 0xd9f7ff,
    transparent: true,
    opacity: 0.86,
    depthWrite: false,
  });

  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3(0, 1, 0);
  private readonly tmpQuat = new THREE.Quaternion();

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.controlSphere.visible = false;
    this.scene.add(this.controlTube.mesh, this.controlSphere);

    // Held ribbon geometry (triangle strip along orbit)
    this.heldCoreMat = new THREE.MeshStandardMaterial({
      color: 0x35c8eb,
      emissive: 0x1680a6,
      emissiveIntensity: 0.72,
      roughness: 0.08,
      metalness: 0.14,
      transparent: true,
      opacity: 0.90,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.heldFoamMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(1.22, 1.48, 1.56),
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.heldCoreMesh = new THREE.Mesh(this.createStripGeometry(RIBBON_SEGMENTS), this.heldCoreMat);
    this.heldFoamMesh = new THREE.Mesh(this.createStripGeometry(RIBBON_SEGMENTS), this.heldFoamMat);
    this.heldCoreMesh.frustumCulled = false;
    this.heldFoamMesh.frustumCulled = false;
    this.heldGroup.add(this.heldCoreMesh, this.heldFoamMesh);
    this.heldGroup.visible = false;
    this.scene.add(this.heldGroup);

    for (let i = 0; i <= RIBBON_SEGMENTS; i++) {
      this.heldSegPoints.push(new THREE.Vector3());
    }

    // Draw stream ribbon
    const drawGeom = this.createStripGeometry(14);
    this.drawPosAttr = drawGeom.getAttribute('position') as THREE.BufferAttribute;
    this.drawMat = new THREE.MeshBasicMaterial({
      color: 0x55d4f2,
      transparent: true,
      opacity: 0.82,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.drawMesh = new THREE.Mesh(drawGeom, this.drawMat);
    this.drawMesh.frustumCulled = false;
    this.drawMesh.visible = false;
    this.scene.add(this.drawMesh);

    // Jet core + foam collar + impact splash disc
    this.jetMat = new THREE.MeshBasicMaterial({
      color: 0x38d0f2,
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
    });
    this.jetFoamMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(1.28, 1.52, 1.62),
      transparent: true,
      opacity: 0.82,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const jetCyl = new THREE.CylinderGeometry(0.08, 0.13, 1, 10, 1, true);
    jetCyl.translate(0, 0.5, 0);
    jetCyl.rotateX(Math.PI * 0.5);
    this.jetCoreMesh = new THREE.Mesh(jetCyl, this.jetMat);

    const foamCyl = new THREE.CylinderGeometry(0.11, 0.17, 1, 10, 1, true);
    foamCyl.translate(0, 0.5, 0);
    foamCyl.rotateX(Math.PI * 0.5);
    this.jetFoamMesh = new THREE.Mesh(foamCyl, this.jetFoamMat);

    this.jetImpactRing = new THREE.Mesh(
      new THREE.RingGeometry(0.18, 0.52, 20),
      this.jetFoamMat
    );
    this.jetGroup.add(this.jetCoreMesh, this.jetFoamMesh, this.jetImpactRing);
    this.jetGroup.visible = false;
    this.scene.add(this.jetGroup);

    // Source highlight ring
    this.sourceRingMat = new THREE.MeshBasicMaterial({
      color: 0x70e4ff,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.sourceRing = new THREE.Mesh(new THREE.RingGeometry(0.45, 0.65, 28), this.sourceRingMat);
    this.sourceRing.rotation.x = -Math.PI * 0.5;
    this.sourceRing.visible = false;
    this.scene.add(this.sourceRing);

    // Freeze box preview
    const boxGeom = new THREE.BoxGeometry(1, 1, 1);
    this.freezePreviewMat = new THREE.MeshBasicMaterial({
      color: 0x8be9ff,
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
    });
    this.freezePreview = new THREE.Mesh(boxGeom, this.freezePreviewMat);
    this.freezePreview.visible = false;
    this.freezeWireMat = new THREE.LineBasicMaterial({
      color: 0xdff9ff,
      transparent: true,
      opacity: 0.82,
    });
    this.freezeWire = new THREE.LineSegments(new THREE.EdgesGeometry(boxGeom), this.freezeWireMat);
    this.freezePreview.add(this.freezeWire);
    this.scene.add(this.freezePreview);

    // Wave aim arc guide
    this.waveAimMat = new THREE.MeshBasicMaterial({
      color: 0x62dcf8,
      transparent: true,
      opacity: 0.34,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.waveAimGuide = new THREE.Mesh(new THREE.PlaneGeometry(1, 1, 8, 1), this.waveAimMat);
    this.waveAimGuide.rotation.x = -Math.PI * 0.5;
    this.waveAimGuide.visible = false;
    this.scene.add(this.waveAimGuide);
  }

  private createStripGeometry(segments: number): THREE.BufferGeometry {
    const geom = new THREE.BufferGeometry();
    const verts = new Float32Array((segments + 1) * 2 * 3);
    const indices: number[] = [];
    for (let i = 0; i < segments; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, b, c, b, d, c);
    }
    const pos = new THREE.BufferAttribute(verts, 3);
    pos.setUsage(THREE.DynamicDrawUsage);
    geom.setAttribute('position', pos);
    geom.setIndex(indices);
    return geom;
  }

  private ensureWavePool(count: number): void {
    while (this.waveMeshes.length < count) {
      const group = new THREE.Group();
      const bodyMat = new THREE.MeshStandardMaterial({
        color: 0x22a6cf,
        emissive: 0x0b4b63,
        emissiveIntensity: 0.28,
        roughness: 0.16,
        metalness: 0.06,
        transparent: true,
        opacity: 0.84,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const crestMat = new THREE.MeshBasicMaterial({
        color: 0xeefcff,
        transparent: true,
        opacity: 0.88,
        side: THREE.DoubleSide,
        depthWrite: false,
      });

      // Curved standing wave sheet
      const bodyGeom = new THREE.PlaneGeometry(1, 1, WAVE_SEGMENTS, 5);
      const bPos = bodyGeom.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < bPos.count; i++) {
        const u = bPos.getX(i); // -0.5 .. 0.5
        const v = bPos.getY(i) + 0.5; // 0 .. 1 from base to top crest
        // Parabolic forward curl & slight crescent bow
        const z = -u * u * 0.45 + Math.sin(v * Math.PI * 0.72) * 0.42;
        const y = v;
        bPos.setXYZ(i, u, y, z);
      }
      bodyGeom.computeVertexNormals();

      const crestGeom = new THREE.TubeGeometry(
        new THREE.CatmullRomCurve3([
          new THREE.Vector3(-0.5, 0.94, 0.14),
          new THREE.Vector3(-0.25, 1.03, 0.36),
          new THREE.Vector3(0, 1.07, 0.44),
          new THREE.Vector3(0.25, 1.03, 0.36),
          new THREE.Vector3(0.5, 0.94, 0.14),
        ]),
        14,
        0.13,
        6,
        false
      );

      const body = new THREE.Mesh(bodyGeom, bodyMat);
      const crest = new THREE.Mesh(crestGeom, crestMat);
      body.renderOrder = 4;
      crest.renderOrder = 4;
      group.add(body, crest);
      group.visible = false;
      this.scene.add(group);
      this.waveMeshes.push({ group, body, crest, bodyMat, crestMat });
    }
  }

  public setIntensity(intensity: number): void {
    this.effectIntensity = Math.max(0, Math.min(1, intensity));
  }

  public hideAimGuides(): void {
    this.sourceRing.visible = false;
    this.freezePreview.visible = false;
    this.waveAimGuide.visible = false;
    this.drawMesh.visible = false;
    this.jetGroup.visible = false;
  }

  public clear(): void {
    this.setControlledWater([], .2);
    this.heldGroup.visible = false;
    this.hideAimGuides();
    for (const w of this.waveMeshes) w.group.visible = false;
    for (const w of this.whips) {
      this.scene.remove(w.mesh, w.foamMesh);
      w.mesh.geometry.dispose();
      w.foamMesh.geometry.dispose();
      (w.mesh.material as THREE.Material).dispose();
      (w.foamMesh.material as THREE.Material).dispose();
    }
    this.whips.length = 0;
    for (const d of this.droplets) {
      this.scene.remove(d.mesh);
    }
    this.droplets.length = 0;
  }

  public setControlledWater(path: readonly THREE.Vector3[], width: number, loop = false,
    sphere?: { position: THREE.Vector3; radius: number }): void {
    this.controlTube.update(path, width, this.clock, this.effectIntensity, 0x49c6eb, loop);
    this.controlSphere.visible = !!sphere && this.effectIntensity > .02;
    if (sphere) {
      this.controlSphere.position.copy(sphere.position);
      const pulse = Math.sin(this.clock * 4) * .035;
      this.controlSphere.scale.set(sphere.radius * (1 + pulse), sphere.radius * (1 - pulse), sphere.radius);
      this.controlSphere.material.opacity = this.effectIntensity * .64;
    }
  }

  public updateHeldRibbon(
    visible: boolean,
    handCenter: THREE.Vector3,
    forward: THREE.Vector3,
    volume: number,
    maxVolume: number
  ): void {
    if (!visible || volume <= 0.02 || this.effectIntensity <= 0.05) {
      this.heldGroup.visible = false;
      return;
    }
    this.heldGroup.visible = true;

    const volRatio = Math.max(0.08, Math.min(1, volume / Math.max(1, maxVolume)));
    const orbitRadius = 0.65 + volRatio * 0.52;
    const ribbonHalfWidth = (0.045 + volRatio * 0.095) * (0.65 + 0.35 * this.effectIntensity);

    this.tmpDir.set(forward.x, 0, forward.z);
    if (this.tmpDir.lengthSq() < 1e-4) this.tmpDir.set(0, 0, -1);
    this.tmpDir.normalize();
    this.tmpRight.crossVectors(this.tmpDir, this.tmpUp).normalize();

    const coreAttr = this.heldCoreMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const foamAttr = this.heldFoamMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const coreArr = coreAttr.array as Float32Array;
    const foamArr = foamAttr.array as Float32Array;

    const phase0 = this.clock * 3.1;
    for (let i = 0; i <= RIBBON_SEGMENTS; i++) {
      const t = i / RIBBON_SEGMENTS;
      const ang = phase0 + t * Math.PI * 1.65;
      const taper = Math.sin(t * Math.PI);
      const r = orbitRadius + Math.sin(ang * 2 + this.clock * 4) * 0.08;
      const lift = Math.sin(ang + this.clock * 2.4) * (0.24 + volRatio * 0.14);

      const px = handCenter.x + this.tmpRight.x * Math.cos(ang) * r + this.tmpDir.x * (Math.sin(ang) * r * 0.68 + 0.18);
      const py = handCenter.y + 0.1 + lift;
      const pz = handCenter.z + this.tmpRight.z * Math.cos(ang) * r + this.tmpDir.z * (Math.sin(ang) * r * 0.68 + 0.18);
      this.heldSegPoints[i].set(px, py, pz);

      const hw = ribbonHalfWidth * (0.35 + 0.85 * taper);
      const fhw = hw * 0.42;
      const v0 = i * 6;
      coreArr[v0] = px;
      coreArr[v0 + 1] = py - hw;
      coreArr[v0 + 2] = pz;
      coreArr[v0 + 3] = px;
      coreArr[v0 + 4] = py + hw;
      coreArr[v0 + 5] = pz;

      // White foam edge riding along top ridge
      foamArr[v0] = px;
      foamArr[v0 + 1] = py + hw * 0.55;
      foamArr[v0 + 2] = pz;
      foamArr[v0 + 3] = px;
      foamArr[v0 + 4] = py + hw + fhw;
      foamArr[v0 + 5] = pz;
    }

    coreAttr.needsUpdate = true;
    foamAttr.needsUpdate = true;
    this.heldCoreMesh.geometry.computeVertexNormals();
    this.heldCoreMat.opacity = (0.72 + 0.2 * volRatio) * (0.5 + 0.5 * this.effectIntensity);
    this.heldFoamMat.opacity = 0.72 * (0.5 + 0.5 * this.effectIntensity);

    if (Math.random() < 0.25 * volRatio * this.effectIntensity) {
      const pick = this.heldSegPoints[Math.floor(Math.random() * this.heldSegPoints.length)];
      this.spawnDroplet(pick, new THREE.Vector3((Math.random() - 0.5) * 0.8, 0.45 + Math.random() * 0.5, (Math.random() - 0.5) * 0.8), 0.35, 0.55, false);
    }
  }

  public updateDrawStream(
    active: boolean,
    sourcePos: THREE.Vector3 | null,
    targetPos: THREE.Vector3
  ): void {
    if (!active || !sourcePos || this.effectIntensity <= 0.05) {
      this.drawMesh.visible = false;
      return;
    }
    this.drawMesh.visible = true;
    const arr = this.drawPosAttr.array as Float32Array;
    const mid = sourcePos.clone().lerp(targetPos, 0.5);
    mid.y += Math.max(0.8, sourcePos.distanceTo(targetPos) * 0.16);

    for (let i = 0; i <= 14; i++) {
      const t = i / 14;
      const omt = 1 - t;
      const px = omt * omt * sourcePos.x + 2 * omt * t * mid.x + t * t * targetPos.x;
      const py =
        omt * omt * sourcePos.y +
        2 * omt * t * mid.y +
        t * t * targetPos.y +
        Math.sin(t * Math.PI * 3 - this.clock * 11) * 0.11;
      const pz = omt * omt * sourcePos.z + 2 * omt * t * mid.z + t * t * targetPos.z;
      const w = 0.06 + Math.sin(t * Math.PI) * 0.09;
      const base = i * 6;
      arr[base] = px;
      arr[base + 1] = py - w;
      arr[base + 2] = pz;
      arr[base + 3] = px;
      arr[base + 4] = py + w;
      arr[base + 5] = pz;
    }
    this.drawPosAttr.needsUpdate = true;

    if (Math.random() < 0.45 * this.effectIntensity) {
      this.spawnDroplet(sourcePos, new THREE.Vector3((Math.random() - 0.5) * 1.4, 1.8 + Math.random() * 1.5, (Math.random() - 0.5) * 1.4), 0.42, 0.8, true);
    }
  }

  public spawnWhip(
    startPos: THREE.Vector3,
    endPos: THREE.Vector3,
    rightVec: THREE.Vector3,
    sweepSign: number
  ): void {
    if (this.effectIntensity <= 0.05) return;
    const coreGeom = this.createStripGeometry(WHIP_SEGMENTS);
    const foamGeom = this.createStripGeometry(WHIP_SEGMENTS);
    const corePos = coreGeom.getAttribute('position') as THREE.BufferAttribute;
    const foamPos = foamGeom.getAttribute('position') as THREE.BufferAttribute;
    const coreArr = corePos.array as Float32Array;
    const foamArr = foamPos.array as Float32Array;

    const dist = startPos.distanceTo(endPos);
    const bow = rightVec.clone().multiplyScalar(sweepSign * Math.min(2.2, dist * 0.24));

    for (let i = 0; i <= WHIP_SEGMENTS; i++) {
      const t = i / WHIP_SEGMENTS;
      const arc = Math.sin(t * Math.PI);
      const px = THREE.MathUtils.lerp(startPos.x, endPos.x, t) + bow.x * arc;
      const py = THREE.MathUtils.lerp(startPos.y, endPos.y, t) + arc * 0.35;
      const pz = THREE.MathUtils.lerp(startPos.z, endPos.z, t) + bow.z * arc;
      const width = (0.045 + arc * 0.13) * (1 - t * 0.35);
      const b = i * 6;
      coreArr[b] = px - rightVec.x * width;
      coreArr[b + 1] = py - width * 0.5;
      coreArr[b + 2] = pz - rightVec.z * width;
      coreArr[b + 3] = px + rightVec.x * width;
      coreArr[b + 4] = py + width * 0.5;
      coreArr[b + 5] = pz + rightVec.z * width;

      foamArr[b] = px;
      foamArr[b + 1] = py + width * 0.3;
      foamArr[b + 2] = pz;
      foamArr[b + 3] = px;
      foamArr[b + 4] = py + width * 0.9;
      foamArr[b + 5] = pz;
    }

    const coreMat = new THREE.MeshBasicMaterial({
      color: 0x35c8eb,
      transparent: true,
      opacity: 0.9 * this.effectIntensity,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const foamMat = new THREE.MeshBasicMaterial({
      color: 0xf0fcff,
      transparent: true,
      opacity: 0.85 * this.effectIntensity,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(coreGeom, coreMat);
    const foamMesh = new THREE.Mesh(foamGeom, foamMat);
    mesh.renderOrder = 4;
    foamMesh.renderOrder = 4;
    this.scene.add(mesh, foamMesh);
    this.whips.push({ mesh, foamMesh, age: 0, life: 0.24 });

    this.spawnSplashBurst(endPos, 7, 3.8);
  }

  public updateJet(
    active: boolean,
    origin: THREE.Vector3,
    hitPos: THREE.Vector3,
    hitNormal?: THREE.Vector3
  ): void {
    if (!active || this.effectIntensity <= 0.05) {
      this.jetGroup.visible = false;
      return;
    }
    this.jetGroup.visible = true;
    const delta = this.tmpDir.copy(hitPos).sub(origin);
    const len = Math.max(0.25, delta.length());
    delta.divideScalar(len);

    this.tmpQuat.setFromUnitVectors(new THREE.Vector3(0, 0, 1), delta);
    this.jetCoreMesh.position.copy(origin);
    this.jetCoreMesh.quaternion.copy(this.tmpQuat);
    const pulse = 1 + Math.sin(this.clock * 28) * 0.14;
    this.jetCoreMesh.scale.set(pulse, pulse, len);

    this.jetFoamMesh.position.copy(origin);
    this.jetFoamMesh.quaternion.copy(this.tmpQuat);
    this.jetFoamMesh.scale.set(pulse * 0.95, pulse * 0.95, len);

    if (hitNormal) {
      this.jetImpactRing.visible = true;
      this.jetImpactRing.position.copy(hitPos).addScaledVector(hitNormal, 0.04);
      this.jetImpactRing.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), hitNormal);
      const rScale = 0.8 + Math.sin(this.clock * 22) * 0.22;
      this.jetImpactRing.scale.set(rScale, rScale, 1);
      if (Math.random() < 0.65 * this.effectIntensity) {
        const spray = hitNormal.clone().multiplyScalar(2.6 + Math.random() * 2.4);
        spray.x += (Math.random() - 0.5) * 3.2;
        spray.y += Math.random() * 2.4;
        spray.z += (Math.random() - 0.5) * 3.2;
        this.spawnDroplet(hitPos, spray, 0.36, 0.9, true);
      }
    } else {
      this.jetImpactRing.visible = false;
    }

    this.jetMat.opacity = 0.8 * this.effectIntensity;
    this.jetFoamMat.opacity = 0.68 * this.effectIntensity;
  }

  public updateSourceReticle(visible: boolean, pos: THREE.Vector3 | null, valid: boolean): void {
    if (!visible || !pos) {
      this.sourceRing.visible = false;
      return;
    }
    this.sourceRing.visible = true;
    this.sourceRing.position.set(pos.x, pos.y + 0.05, pos.z);
    const s = 1 + Math.sin(this.clock * 5) * 0.08;
    this.sourceRing.scale.set(s, s, 1);
    this.sourceRingMat.color.setHex(valid ? 0x67e4ff : 0xf0935e);
  }

  public updateWaveAim(
    visible: boolean,
    origin: THREE.Vector3,
    forward: THREE.Vector3,
    width: number,
    range: number
  ): void {
    if (!visible) {
      this.waveAimGuide.visible = false;
      return;
    }
    this.waveAimGuide.visible = true;
    this.tmpDir.set(forward.x, 0, forward.z).normalize();
    this.waveAimGuide.position.copy(origin).addScaledVector(this.tmpDir, range * 0.35);
    this.waveAimGuide.position.y = origin.y + 0.08;
    const yaw = Math.atan2(this.tmpDir.x, this.tmpDir.z);
    this.waveAimGuide.rotation.set(-Math.PI * 0.5, 0, yaw);
    this.waveAimGuide.scale.set(width, range * 0.65, 1);
  }

  public updateActiveWaves(waves: WaveRenderState[]): void {
    this.ensureWavePool(waves.length);
    for (let i = 0; i < this.waveMeshes.length; i++) {
      const slot = this.waveMeshes[i];
      if (i >= waves.length) {
        slot.group.visible = false;
        continue;
      }
      const w = waves[i];
      slot.group.visible = true;
      slot.group.position.copy(w.origin);
      const yaw = Math.atan2(w.forward.x, w.forward.z);
      slot.group.rotation.set(0, yaw, 0);
      slot.group.scale.set(w.width, w.height, Math.max(0.85, w.height * 0.65));

      const fade = Math.max(0.25, 1 - Math.max(0, w.progress - 0.7) / 0.3);
      slot.bodyMat.opacity = 0.8 * fade * (0.5 + 0.5 * this.effectIntensity);
      slot.crestMat.opacity = 0.88 * fade * (0.5 + 0.5 * this.effectIntensity);

      if (Math.random() < 0.6 * this.effectIntensity) {
        this.tmpRight.set(w.forward.z, 0, -w.forward.x);
        const side = (Math.random() - 0.5) * w.width * 0.9;
        const p = w.origin
          .clone()
          .addScaledVector(this.tmpRight, side)
          .add(new THREE.Vector3(0, w.height * (0.7 + Math.random() * 0.3), 0));
        const vel = w.forward.clone().multiplyScalar(3.5 + Math.random() * 2.5);
        vel.y += 1.4 + Math.random() * 1.4;
        this.spawnDroplet(p, vel, 0.38, 1.1, true);
      }
    }
  }

  public updateFreezePreview(
    visible: boolean,
    pos: THREE.Vector3,
    quat: THREE.Quaternion,
    extents: THREE.Vector3,
    valid: boolean,
    isThawMode: boolean
  ): void {
    if (!visible) {
      this.freezePreview.visible = false;
      return;
    }
    this.freezePreview.visible = true;
    this.freezePreview.position.copy(pos);
    this.freezePreview.quaternion.copy(quat);
    this.freezePreview.scale.copy(extents);
    const hex = isThawMode ? 0xffcf88 : valid ? 0x8beeff : 0xf28268;
    this.freezePreviewMat.color.setHex(hex);
    this.freezeWireMat.color.setHex(hex);
    this.freezePreviewMat.opacity = valid ? 0.28 : 0.2;
  }

  public spawnSplashBurst(pos: THREE.Vector3, count = 8, speed = 3.2): void {
    if (this.effectIntensity <= 0.05) return;
    const total = Math.max(1, Math.round(count * this.effectIntensity));
    for (let i = 0; i < total; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = (0.35 + Math.random() * 0.65) * speed;
      const vel = new THREE.Vector3(
        Math.cos(ang) * spd,
        (0.55 + Math.random() * 0.75) * speed,
        Math.sin(ang) * spd
      );
      this.spawnDroplet(pos, vel, 0.42 + Math.random() * 0.2, 0.95, i % 3 === 0);
    }
  }

  public spawnFrostBurst(pos: THREE.Vector3, count = 12): void {
    if (this.effectIntensity <= 0.05) return;
    const total = Math.max(2, Math.round(count * this.effectIntensity));
    for (let i = 0; i < total; i++) {
      if (this.droplets.length >= 90) break;
      const mesh = new THREE.Mesh(this.dropletGeom, this.dropMatFrost);
      mesh.position.copy(pos).add(new THREE.Vector3((Math.random() - 0.5) * 0.9, (Math.random() - 0.3) * 0.6, (Math.random() - 0.5) * 0.9));
      const s = 0.7 + Math.random() * 0.8;
      mesh.scale.setScalar(s);
      this.scene.add(mesh);
      this.droplets.push({
        mesh,
        vel: new THREE.Vector3((Math.random() - 0.5) * 2.8, 1.2 + Math.random() * 2.2, (Math.random() - 0.5) * 2.8),
        age: 0,
        life: 0.45 + Math.random() * 0.25,
        startScale: s,
        gravityScale: 0.35,
      });
    }
  }

  private spawnDroplet(
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    life: number,
    scale: number,
    foam: boolean
  ): void {
    if (this.droplets.length >= 90) return;
    const mesh = new THREE.Mesh(this.dropletGeom, foam ? this.dropMatFoam : this.dropMatWater);
    mesh.position.copy(pos);
    mesh.scale.setScalar(scale);
    this.scene.add(mesh);
    this.droplets.push({
      mesh,
      vel,
      age: 0,
      life,
      startScale: scale,
      gravityScale: 1,
    });
  }

  public update(dt: number): void {
    this.clock += dt;

    for (let i = this.whips.length - 1; i >= 0; i--) {
      const w = this.whips[i];
      w.age += dt;
      const t = w.age / w.life;
      if (t >= 1) {
        this.scene.remove(w.mesh, w.foamMesh);
        w.mesh.geometry.dispose();
        w.foamMesh.geometry.dispose();
        (w.mesh.material as THREE.Material).dispose();
        (w.foamMesh.material as THREE.Material).dispose();
        this.whips.splice(i, 1);
      } else {
        const fade = (1 - t) * this.effectIntensity;
        (w.mesh.material as THREE.MeshBasicMaterial).opacity = 0.9 * fade;
        (w.foamMesh.material as THREE.MeshBasicMaterial).opacity = 0.85 * fade;
      }
    }

    for (let i = this.droplets.length - 1; i >= 0; i--) {
      const d = this.droplets[i];
      d.age += dt;
      const t = d.age / d.life;
      if (t >= 1) {
        this.scene.remove(d.mesh);
        this.droplets.splice(i, 1);
      } else {
        d.vel.y -= 9.81 * d.gravityScale * dt;
        d.mesh.position.addScaledVector(d.vel, dt);
        d.mesh.scale.setScalar(Math.max(0.05, d.startScale * (1 - t * 0.7)));
      }
    }
  }
}
