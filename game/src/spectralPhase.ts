import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { PhaseSettings } from './config';
import { phaseBlocker, phaseBounds, phaseTerrainHeight, phaseUnderground, phaseUpright } from './phaseGeometry';
import { PhysicsRegistry } from './physics';
import { PhysicalCarrySystem } from './physicalCarry';
import { PhaseState, PlayerController } from './player';

type PhaseAction = 'toggle' | 'preference' | 'interact' | 'charge' | 'drop' | 'throw';
type PhasePreference = 'selective' | 'full';
type Clearance = { player?: string; held: boolean; blocker?: RAPIER.Collider };

const exitDirections = [
  [0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0],
  [1, 0, 1], [-1, 0, 1], [1, 0, -1], [-1, 0, -1],
].map(([x, y, z]) => new THREE.Vector3(x, y, z).normalize());

export class SpectralPhase {
  public preference: PhasePreference = 'selective';
  public readonly transitions: { state: PhaseState; position: THREE.Vector3 }[] = [];
  public feedback = '';
  private feedbackTime = 0;
  private checkTime = 0;
  private readonly actions: PhaseAction[] = [];
  private exitTarget?: THREE.Vector3;
  private lastClear?: THREE.Vector3;
  private readonly cameraOrigin = new THREE.Vector3();
  private readonly cameraDirection = new THREE.Vector3();
  private readonly carryNormal = new THREE.Vector3();

  constructor(
    private readonly physics: PhysicsRegistry,
    private readonly player: PlayerController,
    private readonly carry: PhysicalCarrySystem,
  ) {}

  get ejecting(): boolean { return this.exitTarget !== undefined; }

  public request(action: PhaseAction): void {
    this.actions.push(action);
  }

  public suspend(): void {
    this.actions.length = 0;
    this.transitions.length = 0;
    this.feedback = '';
    this.feedbackTime = 0;
    this.carry.cancelCharge();
  }

  public reset(): void {
    this.suspend();
    this.exitTarget = undefined;
    this.lastClear = undefined;
    this.checkTime = 0;
    this.preference = 'selective';
  }

  public message(text: string): void {
    this.feedback = text;
    this.feedbackTime = 1.9;
  }

  public leave(settings: PhaseSettings): boolean {
    this.physics.refreshSceneQueries();
    if (this.player.phaseState !== 'solid') {
      const status = this.clearance(this.player.getCenterPos(), settings);
      if (status.player || status.held) {
        this.message('Ability switch blocked by matter · Q to phase out · R to reset');
        return false;
      }
      this.changeState('solid');
    }
    if (this.carry.isHolding() && !this.carry.tryDrop(new THREE.Vector3(), false, false,
      this.player.getCollider(), this.player.getBody())) {
      this.message('Clear the held object before switching abilities');
      return false;
    }
    this.player.setCarryState('none', null, undefined);
    this.reset();
    return true;
  }

  public step(dt: number, settings: PhaseSettings): void {
    if (this.feedbackTime > 0 && (this.feedbackTime -= dt) <= 0) this.feedback = '';
    for (const action of this.actions) this.process(action, settings);
    this.actions.length = 0;

    const state = this.player.phaseState;
    this.checkTime -= dt;
    if (this.exitTarget) {
      this.advanceExit(dt, settings);
      return;
    }
    if (this.checkTime <= 0 && state !== 'solid') {
      this.checkTime = 0.1;
      const center = this.player.getCenterPos();
      const status = this.clearance(center, settings);
      if (!status.player && !status.held) {
        this.lastClear = center;
        if (state === 'embedded') {
          this.changeState('solid');
          this.message('Obstruction cleared · Solidity restored');
          return;
        }
      }
    }
    if (state === 'embedded') return;

    if (this.carry.isHolding()) {
      const rotate = Number(this.player.hasKey('BracketLeft')) - Number(this.player.hasKey('BracketRight'));
      if (rotate) this.carry.rotateManual(rotate * 2.4 * dt, 0);
    }
    const blocked = state === 'solid' && this.carry.getCarryBlockNormal(this.carryNormal);
    this.player.setCarryState(this.carry.getHeldWeightClass(), blocked ? this.carryNormal : null,
      this.carry.getHeldEntity()?.body.handle);
    if (state === 'full') this.player.stepFullPhase(dt, settings);
    else this.player.stepNormalTick(dt);

    if (state !== 'solid' && !settings.carry && !this.carry.isHolding()) return;
    this.player.getCameraOriginAndDir(this.cameraOrigin, this.cameraDirection);
    this.carry.step(dt, this.player.getCenterPos(), this.player.getFeetPosition().y, this.player.getCollider(),
      this.player.getBody(), this.player.yaw, this.player.pitch, this.player.viewMode,
      this.cameraOrigin, this.cameraDirection, this.player.orbitDist, false, this.player.getHorizVel().length());
  }

  private changeState(state: PhaseState): void {
    this.carry.cancelCharge();
    this.carry.setSpectral(state !== 'solid');
    this.player.setPhaseState(state);
    this.transitions.push({ state, position: this.player.getCenterPos() });
    this.checkTime = 0;
  }

  private clearance(center: THREE.Vector3, settings: PhaseSettings): Clearance {
    const origin = this.player.getCenterPos();
    const surface = phaseTerrainHeight(this.physics, center.x, center.z);
    if (!phaseBounds(center, surface, settings.depth)) return { player: 'Valley limits', held: false };
    const below = phaseUnderground(this.physics, center);
    const collider = this.player.getCollider();
    const body = this.player.getBody();
    const blocker = phaseBlocker(this.physics, center, phaseUpright, collider.shape,
      this.player.getSolidCollisionGroups(), body, this.carry.getHeldEntity()?.body);
    const player = below ? 'Below terrain' : blocker ? 'Surrounding matter' : undefined;
    const held = this.carry.isSpectralPoseBlocked(collider, body, center, center.clone().sub(origin));
    return { player, held, blocker };
  }

  private process(action: PhaseAction, settings: PhaseSettings): void {
    const state = this.player.phaseState;
    if (action === 'toggle') {
      this.physics.refreshSceneQueries();
      if (this.exitTarget) {
        this.exitTarget = undefined;
        this.message('Ejection canceled');
      } else if (state === 'solid' || state === 'embedded') {
        if (state === 'solid' && this.carry.isHolding() && !settings.carry) {
          this.message('Place or drop the held object before phasing');
          return;
        }
        const below = phaseUnderground(this.physics, this.player.getCenterPos());
        this.feedback = '';
        this.changeState(below ? 'full' : this.preference);
      } else {
        this.materialize(settings);
      }
      return;
    }
    if (action === 'preference') {
      if (this.exitTarget) return;
      const next = (state === 'solid' || state === 'embedded' ? this.preference : state) === 'full' ? 'selective' : 'full';
      if (state === 'full' && next === 'selective' && phaseUnderground(this.physics, this.player.getCenterPos())) {
        this.message('Surface before switching to Selective Phase');
        return;
      }
      this.preference = next;
      if (state === 'selective' || state === 'full') this.changeState(next);
      return;
    }
    if (state === 'embedded' || this.exitTarget) return;
    const collider = this.player.getCollider();
    const body = this.player.getBody();
    this.physics.refreshSceneQueries();
    if (action === 'interact') {
      if (this.carry.isHolding()) {
        if (!this.carry.tryPlace(collider, body)) this.message('Cannot place here · Aim at a clear surface');
      } else if (state === 'solid' || settings.carry) {
        this.carry.tryGrab(this.player.getCenterPos(), this.player.getFeetPosition().y, collider, body,
          this.player.yaw, this.player.pitch, this.player.viewMode);
      } else {
        this.message('Carry extension is disabled');
      }
    } else if (action === 'charge') {
      this.carry.startThrowCharge();
    } else if (action === 'drop' && this.carry.isHolding()) {
      if (!this.carry.tryDrop(this.player.getHorizVel(), false, false, collider, body)) {
        this.message('Release blocked · Move the held object clear');
      }
    } else if (action === 'throw' && this.carry.phase === 'charging_throw') {
      this.player.getCameraOriginAndDir(this.cameraOrigin, this.cameraDirection);
      if (!this.carry.releaseThrow(this.cameraOrigin, this.cameraDirection, this.player.getVelocity(), collider, body)) {
        this.message('Release blocked · Move the held object clear');
      }
    }
  }

  private materialize(settings: PhaseSettings): void {
    const center = this.player.getCenterPos();
    const status = this.clearance(center, settings);
    if (!status.player && !status.held) {
      this.changeState('solid');
      this.message('Solidity restored');
    } else if (settings.policy === 'unrestricted' && status.player) {
      this.changeState('embedded');
      this.feedback = '';
    } else if (settings.policy === 'eject') {
      this.exitTarget = this.findExit(center, status, settings);
      if (this.exitTarget) {
        this.carry.cancelCharge();
        this.message('Ejecting through matter');
      } else {
        this.message('No nearby exit · Still phased');
      }
    } else {
      this.message(status.player ? `Still phased · ${status.player}` : 'Still phased · Held object obstructed');
    }
  }

  private findExit(center: THREE.Vector3, status: Clearance, settings: PhaseSettings): THREE.Vector3 | undefined {
    const candidates: THREE.Vector3[] = [];
    const directions = [...exitDirections];
    const contact = status.blocker?.contactShape(this.player.getCollider().shape, center, phaseUpright, 0);
    if (contact) directions.unshift(new THREE.Vector3().copy(contact.normal1).normalize());
    for (const distance of [0.45, 1.1, 2.2].filter((distance) => distance < settings.radius).concat(settings.radius)) {
      for (const direction of directions) candidates.push(center.clone().addScaledVector(direction, distance));
    }
    const surface = phaseTerrainHeight(this.physics, center.x, center.z);
    candidates.push(center.clone().setY(surface + this.player.getCollider().halfHeight() + this.player.getCollider().radius() + 0.18));
    if (this.lastClear) candidates.push(this.lastClear);
    const travel = this.player.getVelocity().normalize().multiplyScalar(0.12);
    const score = (candidate: THREE.Vector3) => candidate.distanceTo(center) - travel.dot(candidate.clone().sub(center).normalize());
    return candidates.filter((candidate) => candidate.distanceTo(center) <= settings.radius)
      .sort((a, b) => score(a) - score(b)).slice(0, 40).find((candidate) => {
        const clear = this.clearance(candidate, settings);
        return !clear.player && !clear.held;
      });
  }

  private advanceExit(dt: number, settings: PhaseSettings): void {
    const target = this.exitTarget!;
    const center = this.player.getCenterPos();
    const delta = target.clone().sub(center).clampLength(0, 12 * dt);
    if (delta.lengthSq() > 1e-8) {
      const candidate = center.add(delta);
      const surface = phaseTerrainHeight(this.physics, candidate.x, candidate.z);
      if (phaseBounds(candidate, surface, settings.depth)) {
        this.player.stepPhaseEjection(candidate);
        this.carry.teleportWithPlayer(delta, true);
        return;
      }
      this.exitTarget = undefined;
      this.message('Ejection blocked at valley limit · Still phased');
      return;
    }
    this.exitTarget = undefined;
    const clear = this.clearance(center, settings);
    if (clear.player || clear.held) {
      this.message('Exit obstructed · Still phased');
      return;
    }
    this.changeState('solid');
    this.message('Ejected · Solidity restored');
  }
}
