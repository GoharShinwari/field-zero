import * as THREE from 'three';
import { CONFIG, PropMaterialKind } from './config';
import { getTerrainHeight } from './terrain';

const tuning = CONFIG.flight;
const edge = CONFIG.world.halfSize - tuning.edgeInset;
const edgeScale = (position: number, speed: number): number =>
  THREE.MathUtils.clamp((edge - position * Math.sign(speed)) / tuning.edgeFadeDistance, 0, 1);
export type FlightPhase = 'grounded' | 'falling' | 'takeoff' | 'hover' | 'cruise' | 'boost' | 'brake' | 'landing';

export interface FlightEvent {
  kind: 'takeoff' | 'boost' | 'brake' | 'landing' | 'impact';
  position: THREE.Vector3;
  direction: THREE.Vector3;
  strength: number;
  surface?: PropMaterialKind;
}

export class FlightMotion {
  public active = false;
  public phase: FlightPhase = 'grounded';
  public readonly velocity = new THREE.Vector3();
  public readonly acceleration = new THREE.Vector3();
  public altitude = 0;
  public atBoundary = false;
  public impactBrace = 0;
  public get speed(): number { return this.velocity.length(); }
  public get airflow(): number { return this.active ? Math.min(1, this.speed / tuning.boostSpeed) : 0; }
  public readonly events: FlightEvent[] = [];

  private readonly target = new THREE.Vector3();
  private readonly delta = new THREE.Vector3();
  private readonly before = new THREE.Vector3();
  private liftTarget: number | null = null;
  private landingTime = 0;

  public engage(feet: THREE.Vector3, horizontal: THREE.Vector3, vertical: number, grounded: boolean): void {
    this.active = true;
    this.velocity.copy(horizontal).setY(grounded ? 0 : vertical);
    this.acceleration.set(0, 0, 0);
    this.liftTarget = grounded ? feet.y + tuning.takeoffHeight : null;
    this.phase = grounded ? 'takeoff' : 'hover';
    if (grounded) this.emit('takeoff', feet, THREE.Object3D.DEFAULT_UP, 0.32);
  }

  public disengage(landed: boolean): void {
    this.active = false;
    this.atBoundary = false;
    this.liftTarget = null;
    this.phase = landed ? 'landing' : 'falling';
    this.landingTime = landed ? 0.32 : 0;
  }

  public reset(): void {
    this.disengage(false);
    this.phase = 'grounded';
    this.velocity.set(0, 0, 0);
    this.acceleration.set(0, 0, 0);
    this.altitude = 0;
    this.impactBrace = 0;
    this.events.length = 0;
  }

  public trackGround(dt: number, feet: THREE.Vector3, grounded: boolean, horizontal: THREE.Vector3, vertical: number): void {
    this.impactBrace = Math.max(0, this.impactBrace - dt * 4.8);
    this.landingTime = Math.max(0, this.landingTime - dt);
    this.phase = grounded ? (this.landingTime > 0 ? 'landing' : 'grounded') : 'falling';
    this.altitude = Math.max(0, feet.y - getTerrainHeight(feet.x, feet.z));
    this.velocity.copy(horizontal).setY(vertical);
    this.acceleration.set(0, 0, 0);
  }

  public accelerate(
    dt: number, feet: THREE.Vector3, direction: THREE.Vector3, boosting: boolean,
    braking: boolean, verticalInput: number, landingClearance?: number
  ): void {
    this.before.copy(this.velocity);
    this.impactBrace = Math.max(0, this.impactBrace - dt * 4.8);
    this.altitude = Math.max(0, feet.y - getTerrainHeight(feet.x, feet.z));
    const horizontalCap = boosting ? tuning.boostSpeed : tuning.cruiseSpeed;
    const verticalCap = boosting ? tuning.boostVertical : tuning.cruiseVertical;
    // Scale the entire vector to preserve the aim angle within both speed limits.
    const speedRatio = Math.hypot(direction.x / horizontalCap, direction.y / verticalCap, direction.z / horizontalCap);
    this.target.copy(direction).multiplyScalar(speedRatio > 0 ? 1 / speedRatio : 0);
    if (landingClearance !== undefined && this.target.y < -tuning.landingSpeed) {
      const approachSpeed = Math.sqrt(tuning.landingSpeed ** 2 + 2 * tuning.hoverDecel * landingClearance);
      this.target.y = Math.max(this.target.y, -approachSpeed);
    }
    if (braking || verticalInput !== 0) this.liftTarget = null;
    if (this.liftTarget !== null) {
      const heightToGo = this.liftTarget - feet.y;
      if (heightToGo < 0.045) this.liftTarget = null;
      else this.target.y = Math.min(tuning.takeoffSpeed, heightToGo * 8);
    }
    if (braking) this.target.set(0, 0, 0);

    const xScale = edgeScale(feet.x, this.target.x);
    const zScale = edgeScale(feet.z, this.target.z);
    const heightScale = this.target.y > 0
      ? THREE.MathUtils.clamp((tuning.altitudeLimit - this.altitude) / tuning.altitudeFadeDistance, 0, 1)
      : 1;
    this.atBoundary = Math.min(xScale, zScale, heightScale) < 0.7;
    this.target.set(this.target.x * xScale, this.target.y * heightScale, this.target.z * zScale);
    const rate = braking ? tuning.brakeDecel
      : this.target.lengthSq() < 0.01 ? tuning.hoverDecel
      : this.target.dot(this.velocity) < 0 ? tuning.reversalAccel
      : boosting ? tuning.boostAccel : tuning.cruiseAccel;
    this.delta.subVectors(this.target, this.velocity).clampLength(0, rate * dt);
    this.velocity.add(this.delta);
    // Keep residual momentum from crossing the rim during a late turn.
    this.velocity.x = THREE.MathUtils.clamp(this.velocity.x, Math.min(0, (-edge - feet.x) / dt), Math.max(0, (edge - feet.x) / dt));
    this.velocity.z = THREE.MathUtils.clamp(this.velocity.z, Math.min(0, (-edge - feet.z) / dt), Math.max(0, (edge - feet.z) / dt));
    if (this.velocity.y > 0) {
      this.velocity.y = Math.min(this.velocity.y, Math.max(0, (tuning.altitudeLimit - this.altitude) / dt));
    }

    const previous = this.phase;
    this.phase = braking ? 'brake' : boosting ? 'boost' : this.liftTarget !== null ? 'takeoff' : 'hover';
    if (this.phase === 'boost' && previous !== 'boost' && this.velocity.lengthSq() > 0.01) {
      this.emit('boost', feet, this.target, 0.85);
    } else if (this.phase === 'brake' && previous !== 'brake' && this.before.length() > 8) {
      this.emit('brake', feet, this.before, Math.min(1, this.before.length() / 42));
    }
  }

  public stopLift(): void { this.liftTarget = null; }

  public braceForImpact(strength: number): void {
    this.impactBrace = Math.max(this.impactBrace, strength);
  }

  public finishStep(dt: number): void {
    this.acceleration.subVectors(this.velocity, this.before).multiplyScalar(1 / dt);
    if (this.phase === 'hover' && this.speed > 2.3) this.phase = 'cruise';
  }

  public emit(kind: FlightEvent['kind'], position: THREE.Vector3, direction: THREE.Vector3, strength: number, surface?: PropMaterialKind): void {
    this.events.push({ kind, position: position.clone(), direction: direction.clone().normalize(), strength, surface });
  }
}
