import * as THREE from 'three';
import { AirEffects } from './airEffects';
import { AudioEngine } from './audio';
import { ElementalPoseInput } from './character';
import { AirSettings } from './config';
import { EffectsManager } from './effects';
import {
  applyBoundedImpulse,
  applyContinuousAccel,
  computeVortexAcceleration,
  getEntityMass,
  measureProjectedArea,
  queryConeCandidates,
  querySphereCandidates,
  sweepRayFirstSolid,
} from './forces';
import { PhysicsRegistry } from './physics';
import { PlayerController } from './player';
import { getTerrainHeight } from './terrain';

interface ActiveCyclone {
  center: THREE.Vector3;
  radius: number;
  height: number;
  age: number;
  duration: number;
}

export interface AirHudSnapshot {
  phase: string;
  windActive: boolean;
  shieldActive: boolean;
  aimingCyclone: boolean;
  cycloneRemaining: number;
  hopCooldown: number;
  reticleLabel: string;
  reticleTone: 'ready' | 'locked' | 'blocked';
  reticleSub: string;
  feedback?: { message: string; untilMs: number };
}

const UP = new THREE.Vector3(0, 1, 0);

export class AirBendingController {
  public power?: import('./combatRules').PowerGate;
  private physics: PhysicsRegistry;
  private player: PlayerController;
  private effects: EffectsManager;
  private audio: AudioEngine;
  private getAirEffects: () => AirEffects;

  private settings: AirSettings = {
    gustStrength: 1.0,
    vortexRadius: 5.0,
    vortexDuration: 4.0,
    hopImpulse: 9.5,
    groundedHopOnly: false,
    effectIntensity: 0.88,
  };

  private lmbDownMs = -1;
  private lmbHeld = false;
  private windChanneling = false;
  private rmbHeld = false;
  private shieldDeflectPulse = 0;

  private aimingCyclone = false;
  private cyclonePreviewPos = new THREE.Vector3();
  private activeCyclone: ActiveCyclone | null = null;
  private hopCooldownSec = 0;

  private lastAction: ElementalPoseInput['action'] = 'idle';
  private actionAge = 10;
  public feedback?: { message: string; untilMs: number };

  private camOrigin = new THREE.Vector3();
  private camDir = new THREE.Vector3();
  private eyePos = new THREE.Vector3();
  private castOrigin = new THREE.Vector3();

  constructor(
    physics: PhysicsRegistry,
    player: PlayerController,
    effects: EffectsManager,
    audio: AudioEngine,
    getAirEffects: () => AirEffects
  ) {
    this.physics = physics;
    this.player = player;
    this.effects = effects;
    this.audio = audio;
    this.getAirEffects = getAirEffects;
  }

  public configure(settings: AirSettings): void {
    this.settings = { ...settings };
  }

  public showFeedback(message: string, durationMs = 950): void {
    this.feedback = { message, untilMs: performance.now() + durationMs };
  }

  public suspend(): void {
    this.lmbHeld = false;
    this.lmbDownMs = -1;
    this.windChanneling = false;
    this.rmbHeld = false;
    this.aimingCyclone = false;
    this.audio.setAirLoop(0, 0);
  }

  public reset(): void {
    this.suspend();
    this.activeCyclone = null;
    this.hopCooldownSec = 0;
    this.shieldDeflectPulse = 0;
    this.lastAction = 'idle';
    this.actionAge = 10;
    this.feedback = undefined;
    this.player.setElementalPose(undefined);
    this.getAirEffects().clear();
  }

  public onKeyDownQ(_nowMs: number, repeat: boolean): void {
    if (repeat) return;
    this.aimingCyclone = true;
  }

  public onKeyUpQ(_nowMs: number, playing: boolean): void {
    if (!playing || !this.aimingCyclone) {
      this.aimingCyclone = false;
      return;
    }
    this.aimingCyclone = false;
    this.spawnCyclone();
  }

  public onKeyDownX(repeat: boolean): void {
    if (repeat) return;
    this.triggerAirHop();
  }

  public onMouseDown(button: number, carryActive: boolean): void {
    if (carryActive) return;
    if (button === 2) {
      if (this.aimingCyclone) {
        this.aimingCyclone = false;
        return;
      }
      this.rmbHeld = true;
    } else if (button === 0) {
      this.lmbHeld = true;
      this.lmbDownMs = performance.now();
    }
  }

  public onMouseUp(button: number, playing: boolean): void {
    if (button === 2) {
      this.rmbHeld = false;
      return;
    }
    if (button !== 0) return;
    const heldMs = this.lmbDownMs >= 0 ? performance.now() - this.lmbDownMs : 999;
    const wasChanneling = this.windChanneling;
    this.lmbHeld = false;
    this.lmbDownMs = -1;
    this.windChanneling = false;
    if (playing && !wasChanneling && heldMs < 200) {
      this.castPalmGust();
    }
  }

  private updateOrigins(): void {
    this.player.getCameraOriginAndDir(this.camOrigin, this.camDir);
    this.player.getEyePosition(this.eyePos);
    const hand = this.player.getCastOriginWorld();
    this.castOrigin.copy(this.player.viewMode === 'first' ? this.eyePos : hand);
  }

  private castPalmGust(): void {
    const output = this.power ? this.power() : 1;
    if (output === undefined) return;
    this.updateOrigins();
    const range = 16 * Math.sqrt(output);
    const halfAngle = THREE.MathUtils.degToRad(25);
    const candidates = queryConeCandidates(this.physics, this.eyePos, this.camDir, range, halfAngle, {
      requireDynamic: false,
      excludeHeld: true,
      playerCollider: this.player.getCollider(),
      playerBody: this.player.getBody(),
      checkOcclusion: true,
    });

    const fx = this.getAirEffects();
    fx.spawnGustArc(this.castOrigin.clone().addScaledVector(this.camDir, 1.4), this.camDir, 0.85, this.settings.effectIntensity);
    this.physics.visitActors(this.eyePos, range, (actor, _dir, falloff) => {
      const force = (3 + 8 * falloff) * this.settings.gustStrength * output;
      this.physics.actors?.hit(actor, this.camDir.clone().multiplyScalar(force).add(new THREE.Vector3(0, 1.6, 0)),
        force * .9, this.eyePos);
    }, { direction: this.camDir, cosine: Math.cos(halfAngle), exclude: this.player.getCollider() });

    for (const c of candidates) {
      const ent = c.entity;
      if (ent.isFixed) {
        if (ent.kind === 'wood' && c.surfaceDistance < 4.5 && ent.assembly.volume < 1.2) {
          this.physics.applyEnvironmentalDamage(ent, c.point, 0.25 * this.settings.gustStrength, { allowDetach: true });
        }
        continue;
      }
      const mass = getEntityMass(ent);
      const area = measureProjectedArea(ent, this.camDir);
      const dv = THREE.MathUtils.clamp(
        (5.4 * this.settings.gustStrength * output * area) / Math.max(0.6, mass * 0.45) * (0.25 + 0.75 * c.falloff),
        0.5,
        9.5 * this.settings.gustStrength * output
      );
      const offCenter = ent.currPos.clone().add(new THREE.Vector3(0, 0.16, 0));
      applyBoundedImpulse(ent, this.camDir.clone().multiplyScalar(mass * dv), offCenter, 14, 28);
    }

    for (let i = 0; i < 12; i++) {
      const spread = new THREE.Vector3(
        (Math.random() - 0.5) * 0.45,
        (Math.random() - 0.5) * 0.3,
        (Math.random() - 0.5) * 0.45
      );
      const dir = this.camDir.clone().add(spread).normalize();
      fx.spawnWisp(this.castOrigin.clone().addScaledVector(dir, 0.8), dir.multiplyScalar(19 + Math.random() * 6), 0.36, this.settings.effectIntensity);
    }
    this.lastAction = 'gust';
    this.actionAge = 0;
    this.audio.playAirCast('gust');
  }

  private spawnCyclone(): void {
    if (this.power && this.power(1.55) === undefined) return;
    this.updateOrigins();
    this.updateCycloneTarget();
    this.activeCyclone = {
      center: this.cyclonePreviewPos.clone(),
      radius: this.settings.vortexRadius,
      height: 8.0,
      age: 0,
      duration: this.settings.vortexDuration,
    };
    this.lastAction = 'vortex';
    this.actionAge = 0;
    this.audio.playAirCast('vortex');
  }

  private triggerAirHop(): void {
    if (this.power && this.power(.65) === undefined) return;
    if (this.hopCooldownSec > 0) return;
    if (this.settings.groundedHopOnly && !this.player.isGrounded()) {
      this.showFeedback('Land before using Air Hop', 650);
      return;
    }
    this.updateOrigins();
    const horizFwd = new THREE.Vector3(this.camDir.x, 0, this.camDir.z);
    if (horizFwd.lengthSq() > 1e-4) horizFwd.normalize();
    const imp = horizFwd
      .multiplyScalar(this.settings.hopImpulse * 0.72)
      .add(new THREE.Vector3(0, this.settings.hopImpulse, 0));
    this.player.applyExternalImpulse(imp);
    this.hopCooldownSec = 0.4;
    this.lastAction = 'hop';
    this.actionAge = 0;
    this.getAirEffects().spawnGustArc(
      this.player.getFeetPosition().add(new THREE.Vector3(0, 0.2, 0)),
      UP,
      1.1,
      this.settings.effectIntensity
    );
    this.effects.spawnLandingDust(this.player.getFeetPosition(), 0.35, 'concrete');
    this.audio.playAirCast('hop');
  }

  private updateCycloneTarget(): void {
    const hit = sweepRayFirstSolid(
      this.physics,
      this.camOrigin,
      this.camDir,
      34,
      this.player.getCollider(),
      this.player.getBody()
    );
    if (hit) {
      this.cyclonePreviewPos.copy(hit.point);
      this.cyclonePreviewPos.y = Math.max(hit.point.y, getTerrainHeight(hit.point.x, hit.point.z));
    } else {
      const far = this.eyePos.clone().addScaledVector(this.camDir, 18);
      this.cyclonePreviewPos.set(far.x, getTerrainHeight(far.x, far.z), far.z);
    }
  }

  public stepFixed(worldDt: number, realDt: number): void {
    this.updateOrigins();
    this.hopCooldownSec = Math.max(0, this.hopCooldownSec - realDt);
    this.shieldDeflectPulse = Math.max(0, this.shieldDeflectPulse - realDt * 4);

    if (this.lmbHeld && this.lmbDownMs >= 0 && performance.now() - this.lmbDownMs >= 200) {
      this.windChanneling = true;
    }

    const fx = this.getAirEffects();

    // 1. Sustained Wind Cone (LMB hold)
    if ((this.windChanneling || this.rmbHeld) && worldDt > 0 && this.power &&
      this.power(this.windChanneling && this.rmbHeld ? 1.7 : 1, worldDt) === undefined) {
      this.windChanneling = this.rmbHeld = this.lmbHeld = false;
    }
    if (this.windChanneling && worldDt > 0) {
      const range = 18;
      const halfAngle = THREE.MathUtils.degToRad(24);
      this.physics.visitActors(this.eyePos, range, (actor, _dir, falloff) => {
        this.physics.actors?.hit(actor, this.camDir.clone().multiplyScalar(23 * worldDt * falloff * this.settings.gustStrength), 0);
      }, { direction: this.camDir, cosine: Math.cos(halfAngle), exclude: this.player.getCollider() });
      const candidates = queryConeCandidates(this.physics, this.eyePos, this.camDir, range, halfAngle, {
        requireDynamic: true,
        excludeHeld: true,
        playerCollider: this.player.getCollider(),
        playerBody: this.player.getBody(),
        checkOcclusion: true,
      });
      for (const c of candidates) {
        const mass = getEntityMass(c.entity);
        const area = measureProjectedArea(c.entity, this.camDir);
        const accelMag = THREE.MathUtils.clamp(
          (18 * this.settings.gustStrength * area) / Math.max(0.65, mass * 0.5) * (0.3 + 0.7 * c.falloff),
          2.0,
          24 * this.settings.gustStrength
        );
        const accel = this.camDir.clone().multiplyScalar(accelMag);
        accel.y += 1.6 * c.falloff;
        applyContinuousAccel(c.entity, accel, worldDt, c.point, 26, 26);
      }

      if (Math.random() < 0.85) {
        const spread = new THREE.Vector3((Math.random() - 0.5) * 0.35, (Math.random() - 0.5) * 0.25, (Math.random() - 0.5) * 0.35);
        const dir = this.camDir.clone().add(spread).normalize();
        fx.spawnWisp(this.castOrigin.clone().addScaledVector(dir, 0.6), dir.multiplyScalar(18), 0.52, this.settings.effectIntensity);
      }
    }

    // 2. Frontal Curved Air Shield (RMB hold)
    if (this.rmbHeld && worldDt > 0) {
      const shieldCenter = this.eyePos.clone().addScaledVector(this.camDir, 2.0);
      const incoming = querySphereCandidates(this.physics, shieldCenter, 3.0, {
        requireDynamic: true,
        excludeHeld: true,
        maxCandidates: 24,
      });
      for (const c of incoming) {
        const ent = c.entity;
        const lv = ent.body.linvel();
        const vel = new THREE.Vector3(lv.x, lv.y, lv.z);
        const approach = vel.dot(this.camDir);
        // Approaching player if dot(vel, camDir) < -0.5
        if (approach < -0.5) {
          const mass = getEntityMass(ent);
          const deflectNormal = c.delta.lengthSq() > 0.01 ? c.delta.clone().normalize() : this.camDir.clone();
          const tangent = vel.clone().addScaledVector(this.camDir, -approach);
          if (tangent.lengthSq() < 0.2) tangent.crossVectors(this.camDir, UP);
          tangent.normalize();
          const redirectVel = deflectNormal
            .multiplyScalar(Math.min(12, Math.abs(approach) * 0.75 + 4))
            .addScaledVector(tangent, 5.5);
          const deltaV = redirectVel.sub(vel).clampLength(0, 18 / Math.pow(Math.max(1, mass / 6), 0.35));
          applyBoundedImpulse(ent, deltaV.multiplyScalar(mass), c.point, 20, 26);
          this.shieldDeflectPulse = 1.0;
          fx.spawnGustArc(c.point, deflectNormal, 0.55, this.settings.effectIntensity);
        }
      }
    }

    // 3. Active Cyclone Vortex (Q release)
    if (this.activeCyclone) {
      const cyc = this.activeCyclone;
      cyc.age += worldDt;
      if (cyc.age >= cyc.duration) {
        this.activeCyclone = null;
      } else if (worldDt > 0) {
        const rampIn = THREE.MathUtils.clamp(cyc.age / 0.25, 0, 1);
        const rampOut = THREE.MathUtils.clamp((cyc.duration - cyc.age) / 0.25, 0, 1);
        const envelope = rampIn * rampOut;

        const queryCenter = cyc.center.clone().add(new THREE.Vector3(0, cyc.height * 0.45, 0));
        const bodies = querySphereCandidates(this.physics, queryCenter, Math.max(cyc.radius, cyc.height * 0.65), {
          requireDynamic: true,
          excludeHeld: true,
          maxCandidates: 48,
        });
        const accelOut = new THREE.Vector3();
        this.physics.visitActors(queryCenter, Math.max(cyc.radius, cyc.height * .65), (actor) => {
          computeVortexAcceleration(actor.pos, cyc.center, cyc.radius, cyc.height,
            20 * envelope, 8 * envelope, 15 * envelope, accelOut);
          this.physics.actors?.hit(actor, accelOut.multiplyScalar(worldDt * this.settings.gustStrength), 0);
        }, { exclude: this.player.getCollider() });
        for (const c of bodies) {
          const ent = c.entity;
          computeVortexAcceleration(
            ent.currPos,
            cyc.center,
            cyc.radius,
            cyc.height,
            26 * this.settings.gustStrength * envelope,
            9 * this.settings.gustStrength * envelope,
            19 * this.settings.gustStrength * envelope,
            accelOut
          );
          if (accelOut.lengthSq() > 0.05) {
            const mass = getEntityMass(ent);
            const massFactor = THREE.MathUtils.clamp(Math.sqrt(12 / Math.max(1, mass)), 0.45, 1.3);
            applyContinuousAccel(ent, accelOut.multiplyScalar(massFactor), worldDt, undefined, 42, 24);
          }
        }

        if (Math.random() < worldDt * 18) {
          const a = Math.random() * Math.PI * 2;
          const r = 0.6 + Math.random() * cyc.radius * 0.85;
          fx.spawnWisp(
            new THREE.Vector3(cyc.center.x + Math.cos(a) * r, cyc.center.y + 0.25, cyc.center.z + Math.sin(a) * r),
            new THREE.Vector3(0, 2, 0),
            0.75,
            this.settings.effectIntensity,
            { center: cyc.center, radius: cyc.radius }
          );
        }
      }
    }
  }

  public update(realDt: number, reducedEffects: boolean): void {
    this.actionAge += realDt;
    this.updateOrigins();
    if (this.aimingCyclone) {
      this.updateCycloneTarget();
    }

    let action: ElementalPoseInput['action'] = 'idle';
    let holdBlend = 0;
    if (this.windChanneling) {
      action = 'stream';
      holdBlend = 0.9;
    } else if (this.rmbHeld) {
      action = 'shield';
      holdBlend = 1.0;
    } else if (this.aimingCyclone) {
      action = 'vortex';
      holdBlend = 0.75;
    } else if (this.actionAge < 0.35) {
      action = this.lastAction;
    }
    this.player.setElementalPose({
      ability: 'air',
      action,
      age: this.actionAge,
      holdBlend,
      twoHanded: action === 'shield' || action === 'vortex',
    });

    const cycStrength = this.activeCyclone
      ? THREE.MathUtils.clamp(this.activeCyclone.age / 0.25, 0, 1) *
        THREE.MathUtils.clamp((this.activeCyclone.duration - this.activeCyclone.age) / 0.25, 0, 1)
      : 0;
    const airHit = this.windChanneling ? sweepRayFirstSolid(this.physics, this.eyePos, this.camDir, 18,
      this.player.getCollider(), this.player.getBody()) : null;

    this.getAirEffects().update(realDt, realDt, {
      stream: this.windChanneling ? { from: this.castOrigin, direction: this.camDir,
        reach: Math.min(18, airHit?.distance ?? 18) } : undefined,
      preview: this.aimingCyclone ? { pos: this.cyclonePreviewPos, radius: this.settings.vortexRadius } : undefined,
      vortex: this.activeCyclone
        ? {
            center: this.activeCyclone.center,
            radius: this.activeCyclone.radius,
            height: this.activeCyclone.height,
            strength: cycStrength,
          }
        : undefined,
      shield: this.rmbHeld
        ? { pos: this.eyePos.clone().addScaledVector(this.camDir, 1.8), dir: this.camDir, pulse: this.shieldDeflectPulse }
        : undefined,
      intensity: this.settings.effectIntensity,
      reducedEffects,
    });

    this.audio.setAirLoop(this.windChanneling ? 1 : this.rmbHeld ? 0.45 : 0, cycStrength);
  }

  public getHudSnapshot(): AirHudSnapshot {
    const cycRem = this.activeCyclone ? Math.max(0, this.activeCyclone.duration - this.activeCyclone.age) : 0;
    return {
      phase: this.windChanneling
        ? 'Sustained Wind'
        : this.rmbHeld
          ? 'Air Shield'
          : this.activeCyclone
            ? `Cyclone · ${cycRem.toFixed(1)}s`
            : this.aimingCyclone
              ? 'Aiming Cyclone'
              : 'Wind Ready',
      windActive: this.windChanneling,
      shieldActive: this.rmbHeld,
      aimingCyclone: this.aimingCyclone,
      cycloneRemaining: cycRem,
      hopCooldown: this.hopCooldownSec,
      reticleLabel: this.aimingCyclone
        ? `Cyclone · ${this.settings.vortexRadius.toFixed(1)} m`
        : this.rmbHeld
          ? 'Air Shield Active'
          : '',
      reticleTone: this.aimingCyclone || this.rmbHeld ? 'locked' : 'ready',
      reticleSub: this.aimingCyclone ? 'Release Q to Summon · RMB Cancel' : '',
      feedback: this.feedback,
    };
  }
}
