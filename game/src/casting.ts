import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { AudioEngine } from './audio';
import { CONFIG } from './config';
import { EffectsManager } from './effects';
import { sweepRayFirstSolid } from './forces';
import { PhysicsRegistry, SlashAim } from './physics';
import { PlayerController } from './player';
import type { DamageSource } from './actorInteractions';
import type { Technique } from './combatRules';

export type CastState = 'READY' | 'PRESS_PENDING' | 'FOCUS' | 'RELEASE' | 'RECOVERY';
const SLASH_FORMS = ['Quick Slash', 'Cleave', 'Slash Barrage', 'Spiderweb Cleave', 'Omnidirectional Slash'] as const;
const UP = new THREE.Vector3(0, 1, 0);

export interface FocusStroke {
  rawAxNdc: number;
  rawAyNdc: number;
  rawBxNdc: number;
  rawByNdc: number;
  axNdc: number;
  ayNdc: number;
  bxNdc: number;
  byNdc: number;
  camPos: THREE.Vector3;
  camForward: THREE.Vector3;
  castOrigin: THREE.Vector3;
  slashDir: THREE.Vector3;
  viewProjMatrix: THREE.Matrix4;
  rayA: THREE.Vector3;
  rayB: THREE.Vector3;
  worldNormal: THREE.Vector3;
  worldOffset: number;
}

export interface ActiveDragState {
  active: boolean;
  startX: number;
  startY: number;
  currX: number;
  currY: number;
  effAx: number;
  effAy: number;
  effBx: number;
  effBy: number;
  valid: boolean;
}

export interface CastFeedback {
  message: string;
  untilMs: number;
}

function clampRayEndpointToViewport(
  ox: number,
  oy: number,
  dx: number,
  dy: number,
  desiredDist: number,
  w: number,
  h: number,
  pad = 12
): { x: number; y: number } {
  let maxT = desiredDist;
  if (dx > 1e-5) maxT = Math.min(maxT, (w - pad - ox) / dx);
  else if (dx < -1e-5) maxT = Math.min(maxT, (pad - ox) / dx);

  if (dy > 1e-5) maxT = Math.min(maxT, (h - pad - oy) / dy);
  else if (dy < -1e-5) maxT = Math.min(maxT, (pad - oy) / dy);

  maxT = Math.max(0, maxT);
  return { x: ox + dx * maxT, y: oy + dy * maxT };
}

export function computeEffectiveSegment(
  sx: number,
  sy: number,
  ex: number,
  ey: number,
  viewportW: number,
  viewportH: number
): {
  effAx: number;
  effAy: number;
  effBx: number;
  effBy: number;
  lengthPx: number;
  valid: boolean;
} {
  const dx = ex - sx;
  const dy = ey - sy;
  const len = Math.hypot(dx, dy);
  if (len < CONFIG.casting.focus.minStrokePx) {
    return { effAx: sx, effAy: sy, effBx: ex, effBy: ey, lengthPx: len, valid: false };
  }

  const ux = dx / len;
  const uy = dy / len;
  const targetMinLen =
    Math.min(viewportW, viewportH) * CONFIG.casting.focus.minEffectiveFracOfMinDim;

  if (len >= targetMinLen) {
    return { effAx: sx, effAy: sy, effBx: ex, effBy: ey, lengthPx: len, valid: true };
  }

  const extraNeeded = Math.min(CONFIG.casting.focus.maxEffectiveBoostPx, targetMinLen - len);
  const halfExtra = extraNeeded * 0.5;

  const endA = clampRayEndpointToViewport(sx, sy, -ux, -uy, halfExtra, viewportW, viewportH);
  const endB = clampRayEndpointToViewport(ex, ey, ux, uy, halfExtra, viewportW, viewportH);

  return {
    effAx: endA.x,
    effAy: endA.y,
    effBx: endB.x,
    effBy: endB.y,
    lengthPx: len,
    valid: true,
  };
}

export class CastingSystem {
  public authorize?: (technique: Technique, units: number) => { output: number; source: DamageSource } | undefined;
  public carveGround?: (origin: THREE.Vector3, branches: readonly THREE.Vector3[], output: number) => void;
  private formIndex = 0;
  private omniCount = 7;
  public get omniSlashCount(): number { return this.omniCount; }
  public get slashForm(): typeof SLASH_FORMS[number] { return SLASH_FORMS[this.formIndex]; }
  public state: CastState = 'READY';
  public energy = CONFIG.casting.energy.max;
  public cooldownEndMs = 0;
  public cooldownDurationMs = 0;
  public hasCastOnce = false;

  private pressStartMs = 0;
  private focusStartMs = 0;
  private recoveryStartMs = 0;
  private moveUnlockAtMs = 0;
  private lastCommitMs = -10000;
  private requireFreshKeydown = false;
  private nextPreviewMs = 0;
  public focusPreview: 'clear' | 'partial' | 'intersect' | null = null;

  public cursorX = 0;
  public cursorY = 0;
  public viewportW = 1280;
  public viewportH = 720;

  public strokes: FocusStroke[] = [];
  public drag: ActiveDragState = {
    active: false,
    startX: 0,
    startY: 0,
    currX: 0,
    currY: 0,
    effAx: 0,
    effAy: 0,
    effBx: 0,
    effBy: 0,
    valid: false,
  };

  public feedback: CastFeedback | null = null;

  private camera: THREE.PerspectiveCamera;
  private physics: PhysicsRegistry;
  private player: PlayerController;
  private effects: EffectsManager;
  private audio: AudioEngine;

  constructor(
    camera: THREE.PerspectiveCamera,
    physics: PhysicsRegistry,
    player: PlayerController,
    effects: EffectsManager,
    audio: AudioEngine
  ) {
    this.camera = camera;
    this.physics = physics;
    this.player = player;
    this.effects = effects;
    this.audio = audio;
  }

  public setViewport(w: number, h: number): void {
    const changed = w !== this.viewportW || h !== this.viewportH;
    this.viewportW = Math.max(1, w);
    this.viewportH = Math.max(1, h);
    if (changed && this.state === 'FOCUS') {
      this.cancelFocus('FOCUS CANCELLED');
    }
  }

  public showFeedback(message: string, durationMs = 1100): void {
    this.feedback = {
      message,
      untilMs: performance.now() + durationMs,
    };
  }

  public getCooldownRemainingMs(now: number): number {
    return Math.max(0, this.cooldownEndMs - now);
  }

  public movementLocked(now: number): boolean {
    return this.state === 'FOCUS' || (this.state === 'RECOVERY' && now < this.moveUnlockAtMs);
  }

  public getFocusRemainingMs(now: number): number {
    if (this.state !== 'FOCUS') return 0;
    return Math.max(0, CONFIG.casting.focusMaxMs - (now - this.focusStartMs));
  }

  public getMaxAffordableStrokes(): number {
    if (this.authorize || CONFIG.debug.unlimitedEnergy) return CONFIG.casting.focus.maxGestures;
    const raw = Math.floor(
      (this.energy - CONFIG.casting.focus.baseEnergyCost) /
        CONFIG.casting.focus.perSlashEnergyCost
    );
    return Math.max(0, Math.min(CONFIG.casting.focus.maxGestures, raw));
  }

  public getQueuedEnergyCost(): number {
    if (this.strokes.length === 0) return 0;
    return (
      CONFIG.casting.focus.baseEnergyCost +
      this.strokes.length * CONFIG.casting.focus.perSlashEnergyCost
    );
  }

  public onKeyDownQ(now: number, isRepeat: boolean): void {
    if (isRepeat || this.requireFreshKeydown) return;
    if (this.state !== 'READY') return;

    this.pressStartMs = now;
    this.state = 'PRESS_PENDING';
  }

  public onKeyUpQ(now: number): void {
    this.requireFreshKeydown = false;

    if (this.state === 'PRESS_PENDING') {
      const held = now - this.pressStartMs;
      this.state = 'READY';
      if (held < CONFIG.casting.holdThresholdMs) this.castSlashForm(now);
    } else if (this.state === 'FOCUS') {
      this.commitFocus(now);
    }
  }

  public onMouseMove(dx: number, dy: number): void {
    if (this.state !== 'FOCUS') return;
    this.setCursorPos(this.cursorX + dx, this.cursorY + dy);
  }

  public setCursorPos(x: number, y: number): void {
    if (this.state !== 'FOCUS') return;
    const pad = 12;
    this.cursorX = Math.max(pad, Math.min(this.viewportW - pad, x));
    this.cursorY = Math.max(pad, Math.min(this.viewportH - pad, y));

    if (this.drag.active) {
      this.drag.currX = this.cursorX;
      this.drag.currY = this.cursorY;
      const seg = computeEffectiveSegment(
        this.drag.startX,
        this.drag.startY,
        this.drag.currX,
        this.drag.currY,
        this.viewportW,
        this.viewportH
      );
      this.drag.effAx = seg.effAx;
      this.drag.effAy = seg.effAy;
      this.drag.effBx = seg.effBx;
      this.drag.effBy = seg.effBy;
      this.drag.valid =
        seg.valid && this.strokes.length < this.getMaxAffordableStrokes();
      if (!this.drag.valid) this.focusPreview = null;
    }
  }

  public onMouseDown(button: number): void {
    if (this.state === 'READY' && button === 2) {
      this.cycleSlashForm(1);
      return;
    }
    if (this.state !== 'FOCUS') return;

    if (button === 0) {
      if (this.strokes.length >= this.getMaxAffordableStrokes()) {
        this.audio.playBlocked();
        this.showFeedback(
          this.strokes.length >= CONFIG.casting.focus.maxGestures
            ? 'Five cuts queued'
            : 'Not enough energy for another cut',
          900
        );
        return;
      }
      this.drag = {
        active: true,
        startX: this.cursorX,
        startY: this.cursorY,
        currX: this.cursorX,
        currY: this.cursorY,
        effAx: this.cursorX,
        effAy: this.cursorY,
        effBx: this.cursorX,
        effBy: this.cursorY,
        valid: false,
      };
      this.focusPreview = null;
      this.nextPreviewMs = 0;
    } else if (button === 2) {
      if (this.drag.active) {
        this.drag.active = false;
        this.audio.playUndoTick();
      } else if (this.strokes.length > 0) {
        this.strokes.pop();
        this.audio.playUndoTick();
      }
    }
  }

  public onMouseUp(button: number): void {
    if (this.state !== 'FOCUS' || button !== 0 || !this.drag.active) return;

    const sx = this.drag.startX;
    const sy = this.drag.startY;
    const ex = this.cursorX;
    const ey = this.cursorY;
    this.drag.active = false;

    const seg = computeEffectiveSegment(sx, sy, ex, ey, this.viewportW, this.viewportH);
    if (!seg.valid) return;
    if (this.strokes.length >= this.getMaxAffordableStrokes()) return;

    const toNdc = (px: number, py: number) => ({
      x: (px / this.viewportW) * 2 - 1,
      y: -(py / this.viewportH) * 2 + 1,
    });

    const rawA = toNdc(sx, sy);
    const rawB = toNdc(ex, ey);
    const effA = toNdc(seg.effAx, seg.effAy);
    const effB = toNdc(seg.effBx, seg.effBy);

    const stroke = this.buildStrokeFromNdc(
      effA.x,
      effA.y,
      effB.x,
      effB.y,
      rawA.x,
      rawA.y,
      rawB.x,
      rawB.y,
      CONFIG.casting.focus.range
    );
    if (!stroke) return;

    this.strokes.push(stroke);
    this.audio.playStrokeTick(this.strokes.length - 1);
  }

  /**
   * V0.4 Unified 1P & 3P Targeting:
   * - In 1P: origin = camera eye, plane passes through camera rays A and B.
   * - In 3P (both Quick and Focus): raycast through the stroke midpoint to find the intended
   *   target depth in front of the player, project screen endpoints A & B onto that target depth plane,
   *   and construct the cutting plane + traveling wave from the character's casting origin through A & B.
   */
  private buildStrokeFromNdc(
    axNdc: number,
    ayNdc: number,
    bxNdc: number,
    byNdc: number,
    rawAxNdc = axNdc,
    rawAyNdc = ayNdc,
    rawBxNdc = bxNdc,
    rawByNdc = byNdc,
    maxRange = CONFIG.casting.quick.range
  ): FocusStroke | null {
    this.camera.updateMatrixWorld();
    const camPos = this.camera.position.clone();
    const camForward = new THREE.Vector3();
    this.camera.getWorldDirection(camForward);

    const viewProjMatrix = new THREE.Matrix4().multiplyMatrices(
      this.camera.projectionMatrix,
      this.camera.matrixWorldInverse
    );

    const pA = new THREE.Vector3(axNdc, ayNdc, 0.5).unproject(this.camera);
    const pB = new THREE.Vector3(bxNdc, byNdc, 0.5).unproject(this.camera);
    const camRayA = pA.sub(camPos).normalize();
    const camRayB = pB.sub(camPos).normalize();

    let castOrigin = camPos.clone();
    let rayA = camRayA.clone();
    let rayB = camRayB.clone();

    if (this.player.viewMode === 'third') {
      castOrigin = this.player.getCastOriginWorld();
      const playerHeadPlaneDist = Math.max(
        0.4,
        new THREE.Vector3().subVectors(castOrigin, camPos).dot(camForward)
      );

      // Raycast along stroke midpoint (preferring objects in front of the character!)
      const midNdcX = (axNdc + bxNdc) * 0.5;
      const midNdcY = (ayNdc + byNdc) * 0.5;
      const midWorld = new THREE.Vector3(midNdcX, midNdcY, 0.5).unproject(this.camera);
      const midRayDir = midWorld.sub(camPos).normalize();

      const aimRay = new RAPIER.Ray(
        { x: camPos.x, y: camPos.y, z: camPos.z },
        { x: midRayDir.x, y: midRayDir.y, z: midRayDir.z }
      );
      const hit = this.physics.world.castRay(
        aimRay,
        maxRange + playerHeadPlaneDist + 2,
        true,
        undefined,
        undefined,
        undefined,
        undefined,
        (col) => {
          if (col.handle === this.player.getColliderHandle()) return false;
          return true;
        }
      );

      let targetDepth = playerHeadPlaneDist + Math.min(16, maxRange * 0.65);
      if (hit && hit.timeOfImpact > playerHeadPlaneDist + 0.35) {
        targetDepth = hit.timeOfImpact;
      } else {
        // Secondary raycast along camera center if stroke midpoint aimed past silhouette
        const centerRay = new RAPIER.Ray(
          { x: camPos.x, y: camPos.y, z: camPos.z },
          { x: camForward.x, y: camForward.y, z: camForward.z }
        );
        const cHit = this.physics.world.castRay(
          centerRay,
          maxRange + playerHeadPlaneDist + 2,
          true,
          undefined,
          undefined,
          undefined,
          undefined,
          (col) => col.handle !== this.player.getColliderHandle()
        );
        if (cHit && cHit.timeOfImpact > playerHeadPlaneDist + 0.35) {
          targetDepth = cHit.timeOfImpact;
        }
      }

      const cosA = Math.max(0.25, camRayA.dot(camForward));
      const cosB = Math.max(0.25, camRayB.dot(camForward));
      const targetA = camPos.clone().addScaledVector(camRayA, targetDepth / cosA);
      const targetB = camPos.clone().addScaledVector(camRayB, targetDepth / cosB);

      rayA = targetA.sub(castOrigin).normalize();
      rayB = targetB.sub(castOrigin).normalize();
    }

    const normal = new THREE.Vector3().crossVectors(rayA, rayB);
    if (normal.lengthSq() < 1e-6) return null;
    normal.normalize();
    const worldOffset = normal.dot(castOrigin);

    const slashDir = new THREE.Vector3().subVectors(rayB, rayA);
    if (slashDir.lengthSq() < 1e-6) slashDir.copy(camForward);
    else slashDir.normalize();

    return {
      rawAxNdc,
      rawAyNdc,
      rawBxNdc,
      rawByNdc,
      axNdc,
      ayNdc,
      bxNdc,
      byNdc,
      camPos,
      camForward,
      castOrigin,
      slashDir,
      viewProjMatrix,
      rayA,
      rayB,
      worldNormal: normal,
      worldOffset,
    };
  }

  private tryQuickCast(now: number): void {
    const cd = this.getCooldownRemainingMs(now);
    if (cd > 0) {
      this.audio.playBlocked();

      this.state = 'READY';
      return;
    }

    const cost = CONFIG.casting.quick.energyCost;
    if (!this.authorize && !CONFIG.debug.unlimitedEnergy && this.energy < cost) {
      this.audio.playBlocked();
      this.showFeedback('Not enough energy');
      this.state = 'READY';
      return;
    }

    this.player.triggerCastAnimation(0);

    const { ndcA, ndcB, range, travelSpeed, tolerancePx, cooldownMs } = CONFIG.casting.quick;
    const stroke = this.buildStrokeFromNdc(
      ndcA.x,
      ndcA.y,
      ndcB.x,
      ndcB.y,
      ndcA.x,
      ndcA.y,
      ndcB.x,
      ndcB.y,
      range
    );
    if (!stroke) {
      this.state = 'READY';
      return;
    }

    const cast = this.authorize?.('dismantle', 1);
    if (this.authorize && !cast) { this.state = 'READY'; return; }
    if (!this.authorize && !CONFIG.debug.unlimitedEnergy) {
      this.energy = Math.max(0, this.energy - cost);
    }
    this.cooldownDurationMs = cooldownMs;
    this.cooldownEndMs = now + cooldownMs;
    this.lastCommitMs = now;
    this.hasCastOnce = true;

    this.dispatchTravelingSlashes([stroke], range, travelSpeed, tolerancePx, cast);
    this.effects.triggerHandRelease('quick', 0);
    this.effects.triggerReleaseKick(false);
    this.state = 'READY';
  }

  public cycleSlashForm(direction: number): void {
    if (this.state !== 'READY') return;
    this.formIndex = (this.formIndex + direction + SLASH_FORMS.length) % SLASH_FORMS.length;
    this.audio.playInterfaceCue(false);
  }

  public cycleOmniCount(): void {
    if (this.slashForm !== 'Omnidirectional Slash' || this.state !== 'READY') return;
    this.omniCount = this.omniCount === 11 ? 5 : this.omniCount + 2;
    this.audio.playInterfaceCue(false);
  }

  public castSlashForm(now: number): void {
    if (this.state !== 'READY') return;
    const form = this.slashForm;
    if (form === 'Quick Slash') {
      this.tryQuickCast(now);
      return;
    }
    const cd = this.getCooldownRemainingMs(now);
    if (cd > 0) {

      return;
    }
    const eye = this.player.getEyePosition();
    const forward = this.camera.getWorldDirection(new THREE.Vector3());
    const contact = form === 'Cleave' ? sweepRayFirstSolid(this.physics, eye, forward, 3.4,
      this.player.getCollider(), this.player.getBody()) : null;
    const targetActor = contact && this.physics.actors?.fromCollider(contact.collider);
    if (form === 'Cleave' && (!contact || (!contact.entity && !targetActor))) {
      this.showFeedback('Cleave needs a target within 3.4 m');
      return;
    }
    const units = form === 'Cleave' ? 1.1 : form === 'Omnidirectional Slash' ? 2.2 : 1.8;
    const cast = this.authorize?.('dismantle', units);
    if (this.authorize && !cast) return;
    if (!this.authorize && !CONFIG.debug.unlimitedEnergy) {
      const cost = CONFIG.casting.quick.energyCost * units;
      if (this.energy < cost) { this.showFeedback('Not enough energy'); return; }
      this.energy -= cost;
    }
    const output = cast?.output ?? 1;
    const source: DamageSource = { ...(cast?.source ?? { kind: 'cutting', faction: 'player' }), technique: form };
    if (contact) {
      const target = contact.entity;
      const material = target?.assembly.impactMaterial ?? target?.kind ?? 'concrete';
      const toughness = targetActor ? Math.sqrt(targetActor.scale) :
        Math.sqrt(CONFIG.impact.resistance[material] / CONFIG.impact.resistance.concrete) *
          (target?.structuralIntegrity ?? 1) * (target?.matterBraced ? 1.25 : 1);
      const origin = eye.clone().addScaledVector(forward, Math.max(0, contact.distance - .35));
      this.castFromActor(origin, forward, 2 + Math.min(2, target?.assembly.boundingRadius ?? 1),
        output * (1 + Math.min(1.2, toughness * .42)), 28 + Math.min(22, toughness * 9), source,
        { delay: 0, vertical: target ? !target.isFixed : false });
    } else {
      const web = form === 'Spiderweb Cleave';
      const around = form === 'Omnidirectional Slash';
      const starts = around ? this.omniCount : web ? 5 : 4;
      const angle = around ? Math.PI * 2 / starts : web ? .29 : .115;
      const directions: THREE.Vector3[] = [];
      const counter = { newPieces: 0, budgetExceeded: false };
      const from = web ? this.player.getFeetPosition().addScaledVector(UP, .45) : eye.clone().addScaledVector(UP, -.15);
      if (around || web) {
        forward.y = 0;
        if (forward.lengthSq() < .05) forward.set(0, 0, -1);
        forward.normalize();
      }
      for (let index = 0; index < starts; index++) {
        const heading = angle * (around ? index : index - (starts - 1) * .5);
        const direction = forward.clone().applyAxisAngle(UP, heading);
        directions.push(direction);
        this.castFromActor(from, direction, around ? 13 : web ? 15 : 29, output, around ? 20 : 23, source,
          { delay: index * (around ? 8 : 52), index, vertical: web || !around && index % 2 === 1, counter });
      }
      if (web) this.carveGround?.(from, directions, output);
    }
    this.cooldownDurationMs = CONFIG.casting.quick.cooldownMs * units;
    this.cooldownEndMs = now + this.cooldownDurationMs;
    this.lastCommitMs = now;
    this.hasCastOnce = true;
    this.player.triggerCastAnimation(0);
    this.effects.triggerHandRelease('quick', 0);
    this.effects.triggerReleaseKick(false);

  }

  private enterFocus(now: number): void {
    const cd = this.getCooldownRemainingMs(now);
    if (cd > 0) {
      this.audio.playBlocked();

      this.state = 'READY';
      this.requireFreshKeydown = true;
      return;
    }

    const minFocusCost =
      CONFIG.casting.focus.baseEnergyCost + CONFIG.casting.focus.perSlashEnergyCost;
    if (!this.authorize && !CONFIG.debug.unlimitedEnergy && this.energy < minFocusCost) {
      this.audio.playBlocked();
      this.showFeedback(`Focus needs ${minFocusCost} energy`);
      this.state = 'READY';
      this.requireFreshKeydown = true;
      return;
    }

    this.state = 'FOCUS';
    this.focusStartMs = now;
    this.strokes = [];
    this.drag.active = false;
    this.cursorX = this.viewportW * 0.5;
    this.cursorY = this.viewportH * 0.5;

    this.player.setControlsEnabled(false, false);
    this.player.setFocusAim(true);
    this.physics.setTimeScale(CONFIG.casting.focusTimeScale);
    this.effects.setFocusPose(true);
    this.audio.playActivationPulse();
    this.audio.setFocusHum(true);
  }

  public cancelFocus(reason?: string): void {
    if (this.state !== 'FOCUS' && this.state !== 'PRESS_PENDING') return;
    const wasFocus = this.state === 'FOCUS';
    this.state = 'READY';
    this.strokes = [];
    this.drag.active = false;
    this.requireFreshKeydown = false;

    if (wasFocus) {
      this.audio.setFocusHum(false);
      this.effects.setFocusPose(false);
      this.player.setFocusAim(false);
      this.physics.setTimeScale(1.0);
      this.player.setControlsEnabled(true, true);
      if (reason) this.showFeedback(reason, 900);
    }
  }

  public suspend(): void {
    this.cancelFocus();
    this.requireFreshKeydown = false;
    if (this.state === 'RECOVERY') {
      this.state = 'READY';
      this.physics.setTimeScale(1);
      this.player.setControlsEnabled(true, true);
    }
  }

  private slashAim(stroke: FocusStroke, maxRange: number, tolerancePx: number): SlashAim {
    return {
      ...stroke,
      screenAx: (stroke.axNdc * 0.5 + 0.5) * this.viewportW,
      screenAy: (-stroke.ayNdc * 0.5 + 0.5) * this.viewportH,
      screenBx: (stroke.bxNdc * 0.5 + 0.5) * this.viewportW,
      screenBy: (-stroke.byNdc * 0.5 + 0.5) * this.viewportH,
      viewportW: this.viewportW, viewportH: this.viewportH, maxRange, tolerancePx,
    };
  }

  private updateFocusPreview(now: number): void {
    if (!this.drag.active || !this.drag.valid || now < this.nextPreviewMs) return;
    this.nextPreviewMs = now + 70;
    const { effAx, effAy, effBx, effBy } = this.drag;
    const ax = 2 * effAx / this.viewportW - 1;
    const ay = 1 - 2 * effAy / this.viewportH;
    const bx = 2 * effBx / this.viewportW - 1;
    const by = 1 - 2 * effBy / this.viewportH;
    const { range, endpointTolerancePx } = CONFIG.casting.focus;
    const stroke = this.buildStrokeFromNdc(ax, ay, bx, by, ax, ay, bx, by, range);
    this.focusPreview = stroke ? this.physics.previewSlash(this.slashAim(stroke, range, endpointTolerancePx)) : null;
  }

  private commitFocus(now: number): void {
    this.drag.active = false;
    this.audio.setFocusHum(false);
    this.effects.setFocusPose(false);

    if (this.strokes.length === 0) {
      this.state = 'READY';
      this.player.setFocusAim(false);
      this.physics.setTimeScale(1.0);
      this.player.setControlsEnabled(true, true);
      return;
    }

    const cast = this.authorize?.('dismantle-focus', this.strokes.length);
    if (this.authorize && !cast) { this.cancelFocus(); return; }
    const cost = this.getQueuedEnergyCost();
    if (!this.authorize && !CONFIG.debug.unlimitedEnergy) {
      this.energy = Math.max(0, this.energy - cost);
    }

    const cooldownMs = CONFIG.casting.focus.cooldownMs;
    this.cooldownDurationMs = cooldownMs;
    this.cooldownEndMs = now + cooldownMs;
    this.lastCommitMs = now;
    this.hasCastOnce = true;

    const firstStroke = this.strokes[0];
    const leadAngle = Math.atan2(
      firstStroke.byNdc - firstStroke.ayNdc,
      firstStroke.bxNdc - firstStroke.axNdc
    );

    this.player.triggerCastAnimation(leadAngle);
    this.player.setFocusAim(false);
    this.player.setControlsEnabled(false, true);
    this.moveUnlockAtMs = now + CONFIG.casting.postReleaseMoveLockMs;
    this.recoveryStartMs = now;
    this.state = 'RECOVERY';

    this.audio.playFocusReleaseRush();
    this.dispatchTravelingSlashes(
      this.strokes,
      CONFIG.casting.focus.range,
      CONFIG.casting.focus.travelSpeed,
      CONFIG.casting.focus.endpointTolerancePx,
      cast,
    );

    this.strokes = [];
    this.effects.triggerHandRelease('focus', leadAngle);
    this.effects.triggerReleaseKick(true);
  }

  private dispatchTravelingSlashes(
    strokes: FocusStroke[],
    maxRange: number,
    travelSpeed: number,
    tolerancePx: number,
    cast?: { output: number; source: DamageSource },
  ): void {
    this.physics.lastCastFragments = 0;
    maxRange *= Math.sqrt(cast?.output ?? 1);
    const castCounter = { newPieces: 0, budgetExceeded: false };

    for (let i = 0; i < strokes.length; i++) {
      const s = strokes[i];
      const staggerMs = i * 26;
      const uAx = s.axNdc * 0.5 + 0.5;
      const uAy = s.ayNdc * 0.5 + 0.5;
      const uBx = s.bxNdc * 0.5 + 0.5;
      const uBy = s.byNdc * 0.5 + 0.5;

      let advanceRibbon: ((distance: number, remainder: number) => void) | undefined;
      this.physics.queueTravelingSlash({
        ...this.slashAim(s, maxRange, tolerancePx),
        slashIndex: i,
        travelSpeed,
        delayMs: staggerMs,
        castCounter,
        ...cast,
        onLaunch: () => {
          advanceRibbon = this.effects.spawnSlashRibbon(
            s.castOrigin,
            s.rayA,
            s.rayB,
            s.worldNormal,
            maxRange
          );
          this.effects.spawnDistortionWave(uAx, uAy, uBx, uBy, 0.47, 140);
          const midPan = ((s.axNdc + s.bxNdc) * 0.5) * 0.55;
          this.audio.playReleaseSlash(i, midPan);
        },
        onAdvance: (distance, remainder) => advanceRibbon?.(distance, remainder),
      });
    }
  }

  public castFromActor(origin: THREE.Vector3, direction: THREE.Vector3, range: number, output: number,
    damage: number, source: DamageSource, options?: { delay?: number; index?: number; vertical?: boolean;
      counter?: { newPieces: number; budgetExceeded: boolean } }): boolean {
    if (direction.lengthSq() < .5) return false;
    const view = new THREE.PerspectiveCamera(52, 1, .05, range * 2);
    view.position.copy(origin);
    view.lookAt(origin.clone().add(direction));
    view.updateMatrixWorld(true);
    const vertical = options?.vertical ?? false;
    const across = new THREE.Vector3(vertical ? 0 : 1, vertical ? 1 : 0, 0).applyQuaternion(view.quaternion);
    const normal = direction.clone().cross(across).normalize();
    const a = direction.clone().addScaledVector(across, -.38).normalize();
    const b = direction.clone().addScaledVector(across, .38).normalize();
    const maxRange = range * Math.sqrt(output);
    let advance: ((distance: number, remainder: number) => void) | undefined;
    this.physics.queueTravelingSlash({
      worldNormal: normal, worldOffset: normal.dot(origin), camPos: origin, camForward: direction,
      castOrigin: origin, slashDir: across, viewProjMatrix: view.projectionMatrix.clone().multiply(view.matrixWorldInverse),
      screenAx: vertical ? 500 : 110, screenAy: vertical ? 110 : 500,
      screenBx: vertical ? 500 : 890, screenBy: vertical ? 890 : 500, viewportW: 1000, viewportH: 1000,
      maxRange, tolerancePx: 25, slashIndex: options?.index ?? 0, travelSpeed: CONFIG.casting.quick.travelSpeed,
      delayMs: options?.delay ?? 160, output, damage, source,
      castCounter: options?.counter ?? { newPieces: 0, budgetExceeded: false },
      onLaunch: () => {
        advance = this.effects.spawnSlashRibbon(origin, a, b, normal, maxRange);
        const distance = this.camera.position.distanceTo(origin);
        if (distance < 45) this.audio.playReleaseSlash(0, origin.clone().project(this.camera).x * .55);
      },
      onAdvance: (distance, remainder) => advance?.(distance, remainder),
    });
    return true;
  }

  public update(now: number, realDt: number): void {
    if (this.feedback && now >= this.feedback.untilMs) {
      this.feedback = null;
    }

    if (
      this.state !== 'FOCUS' &&
      now - this.lastCommitMs >= CONFIG.casting.energy.regenDelayMs
    ) {
      this.energy = Math.min(
        CONFIG.casting.energy.max,
        this.energy + CONFIG.casting.energy.regenPerSec * realDt
      );
    }

    if (this.state === 'PRESS_PENDING') {
      if (now - this.pressStartMs >= CONFIG.casting.holdThresholdMs) {
        this.enterFocus(now);
      }
    } else if (this.state === 'FOCUS') {
      this.updateFocusPreview(now);
      if (now - this.focusStartMs >= CONFIG.casting.focusMaxMs) {
        this.requireFreshKeydown = true;
        this.commitFocus(now);
      }
    } else if (this.state === 'RECOVERY') {
      const tRamp = Math.min(
        1,
        (now - this.recoveryStartMs) / CONFIG.casting.recoveryRampMs
      );
      const scale =
        CONFIG.casting.focusTimeScale +
        (1 - CONFIG.casting.focusTimeScale) * tRamp;
      this.physics.setTimeScale(scale);

      if (now >= this.moveUnlockAtMs) {
        this.player.setControlsEnabled(true, true);
      }
      if (tRamp >= 1 && now >= this.moveUnlockAtMs) {
        this.physics.setTimeScale(1.0);
        this.state = 'READY';
      }
    }
  }

  public reset(): void {
    this.state = 'READY';
    this.energy = CONFIG.casting.energy.max;
    this.cooldownEndMs = 0;
    this.cooldownDurationMs = 0;
    this.strokes = [];
    this.drag.active = false;
    this.feedback = null;
    this.requireFreshKeydown = false;
    this.audio.setFocusHum(false);
    this.effects.setFocusPose(false);
    this.player.setFocusAim(false);
    this.physics.setTimeScale(1.0);
    this.player.setControlsEnabled(true, true);
  }
}
