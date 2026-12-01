import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import type { ActorKey } from './actorInteractions';
import { Arena } from './arena';
import { CONFIG } from './config';
import { applyBoundedImpulse, getEntityMass, hasLineOfSight, sweepRayFirstSolid } from './forces';
import { LimitlessSettings } from './limitlessSettings';
import { PhysicsRegistry, SliceableEntity } from './physics';
import { PlayerController } from './player';
import { getTerrainHeight, isTerrainUneditableAt, waterAt } from './terrain';
import { WaterFlowSystem } from './waterFlow';

export type SpatialTechnique = 'blue' | 'red' | 'purple';
export type SpatialEffect = SpatialTechnique | 'infinity';
export type SpatialCue = 'converge' | 'repulse' | 'blue-launch' | 'red-launch' | 'purple-launch' | 'carve' | 'blocked' | 'neutral' | 'resist';
export const SPATIAL_NAMES = { blue: 'Lapse · Blue', red: 'Reversal · Red', purple: 'Hollow Purple' } as const;
const TECHNIQUES: SpatialTechnique[] = ['blue', 'red', 'purple'];
const CHARGE_TIME = { blue: 1.2, red: 1.1, purple: 1.8 };
const IDENTITY = new THREE.Quaternion();
const SOLIDS = RAPIER.QueryFilterFlags.EXCLUDE_SENSORS;
const INFINITY_OUTER = 2.6;
const INFINITY_GAP = 0.35;

interface Aim {
  origin: THREE.Vector3;
  direction: THREE.Vector3;
  target: THREE.Vector3;
  valid: boolean;
  surface: boolean;
  orbRadius: number;
  stopLabel?: string;
}

interface Cast {
  technique: SpatialTechnique;
  age: number;
  alternate: boolean;
}

interface BlueField {
  center: THREE.Vector3;
  radius: number;
  remaining: number;
  strength: number;
  damageTimer: number;
  settings: LimitlessSettings;
}

interface SpatialShot {
  position: THREE.Vector3;
  direction: THREE.Vector3;
  remaining: number;
  radius: number;
  speed: number;
  charge: number;
  orbRadius: number;
  settings: LimitlessSettings;
}

interface BlueShot extends SpatialShot {
  fieldDuration: number;
}

interface PurpleShot extends SpatialShot {
  budget: { pieces: number; work: number };
  ejected: Set<number>;
  hitActors: Set<ActorKey>;
  wakeTime: number;
  output: number;
  distance: number;
  stalled: number;
}

interface SpatialTarget {
  entity: SliceableEntity;
  collider: RAPIER.Collider;
  point: THREE.Vector3;
  distance: number;
}

export interface SpatialEvent {
  technique: SpatialEffect;
  position: THREE.Vector3;
  direction: THREE.Vector3;
  radius: number;
  style: 'pulse' | 'rim' | 'wake' | 'ripple' | 'stop';
  end?: THREE.Vector3;
}

function approachAllowance(gap: number, closing: number): number {
  const safeSpeed = 7 * Math.max(0, gap - INFINITY_GAP);
  const blend = THREE.MathUtils.smoothstep(gap, INFINITY_OUTER * 0.65, INFINITY_OUTER);
  return THREE.MathUtils.lerp(Math.min(closing, safeSpeed), closing, blend);
}

export class LimitlessController {
  public power?: import('./combatRules').PowerGate;
  public technique: SpatialTechnique = 'blue';
  public infinity = false;
  public field?: BlueField;
  public blue?: BlueShot;
  public red?: SpatialShot;
  public purple?: PurpleShot;
  public aiming?: Cast;
  public preview?: Aim;
  public feedback?: string;
  public castAge = 10;
  public castAction: SpatialTechnique = 'blue';
  public readonly events: SpatialEvent[] = [];
  private pending?: Cast;
  private detonate = false;
  private age = 0;
  private feedbackUntil = 0;
  private rippleAt = 0;
  private readonly selectedOutput: Record<SpatialTechnique, number> = { blue: 100, red: 100, purple: 100 };
  private infinityContacts: { entity: SliceableEntity; collider: RAPIER.Collider; contact: RAPIER.ShapeContact }[] = [];

  constructor(
    private readonly physics: PhysicsRegistry,
    private readonly player: PlayerController,
    private readonly arena: Arena,
    private readonly water: WaterFlowSystem,
    private readonly settings: () => LimitlessSettings,
    private readonly cue: (cue: SpatialCue, position: THREE.Vector3, strength: number) => void,
  ) {}

  public choose(technique?: SpatialTechnique): void {
    this.cancelAim();
    this.technique = technique ?? TECHNIQUES[(TECHNIQUES.indexOf(this.technique) + 1) % TECHNIQUES.length];
  }

  public toggleInfinity(): void {
    this.infinity = !this.infinity;
    this.infinityContacts.length = 0;
    this.cue('neutral', this.player.getCenterPos(), this.infinity ? 0.64 : 0.32);
  }

  public press(alternate: boolean): void {
    if (this.aiming || this.pending) return;
    if (this.technique === 'blue' && this.blue) {
      this.show('Blue is still traveling');
      return;
    }
    if (this.technique === 'red' && this.red) {
      this.detonate = true;
      return;
    }
    if (this.technique === 'purple' && this.purple) {
      this.show('Hollow Purple is still traveling');
      return;
    }
    this.aiming = { technique: this.technique, age: 0, alternate };
  }

  public release(): void {
    this.pending = this.aiming;
    this.aiming = undefined;
    this.preview = undefined;
  }

  public cancelAim(): void {
    this.aiming = this.pending = this.preview = undefined;
    this.detonate = false;
  }

  public cancel(): void {
    const wasAiming = !!(this.aiming || this.pending);
    this.cancelAim();
    if (wasAiming) return;
    if (this.blue) {
      this.emit('blue', this.blue.position, this.blue.direction, this.blue.orbRadius, 'stop');
      this.blue = undefined;
    }
    this.endBlueField();
  }

  public reset(): void {
    this.cancelAim();
    this.field = this.blue = this.red = this.purple = undefined;
    this.infinity = false;
    this.infinityContacts.length = this.events.length = 0;
    this.age = this.feedbackUntil = this.rippleAt = 0;
    this.feedback = undefined;
    this.castAge = 10;
    this.technique = 'blue';
  }

  public get outputPercent(): number {
    return this.selectedOutput[this.technique];
  }

  public adjustOutput(change: number): void {
    this.selectedOutput[this.technique] = THREE.MathUtils.clamp(this.outputPercent + change * 5, 10, 100);
  }

  private outputScale(technique: SpatialTechnique): number {
    return this.selectedOutput[technique] / 100;
  }

  public charge(cast = this.aiming): number {
    return cast ? THREE.MathUtils.smoothstep(cast.age, 0.16, this.chargeTime(cast.technique)) : 0;
  }

  private chargeTime(technique: SpatialTechnique): number {
    return CHARGE_TIME[technique] * (0.58 + 0.42 * this.outputScale(technique));
  }

  public previewSize(technique: SpatialTechnique, charge: number, settings = this.settings(),
    alternate = this.aiming?.alternate ?? false): { radius: number; range: number } {
    const output = this.outputScale(technique);
    const radiusScale = Math.sqrt(output);
    const rangeScale = 0.42 + 0.58 * output;
    if (technique === 'blue') return {
      radius: THREE.MathUtils.lerp(Math.min(6, settings.blueRadius), settings.blueRadius, charge) * radiusScale,
      range: settings.blueRange * rangeScale,
    };
    if (technique === 'red') {
      const base = alternate ? Math.min(7.5, settings.redRadius) : charge > 0 ? THREE.MathUtils.lerp(3, settings.redRadius, charge) : 10;
      return { radius: base * radiusScale, range: (charge > 0 && !alternate ? settings.redRange : base) * rangeScale };
    }
    return {
      radius: THREE.MathUtils.lerp(1.45, settings.purpleRadius, charge) * radiusScale,
      range: THREE.MathUtils.lerp(Math.min(45, settings.purpleRange), settings.purpleRange, charge) * rangeScale,
    };
  }

  private aim(technique: SpatialTechnique, range: number, charge = 0): Aim {
    const eyeOrigin = this.player.getEyePosition();
    const cam = new THREE.Vector3();
    const direction = new THREE.Vector3();
    this.player.getCameraOriginAndDir(cam, direction);
    const cameraOffset = eyeOrigin.distanceTo(cam);
    const eye = this.player.getCollider();
    const body = this.player.getBody();
    const hit = sweepRayFirstSolid(this.physics, cam, direction, range + cameraOffset, eye, body);
    const surface = !!hit && eyeOrigin.distanceTo(hit.point) <= range;
    const target = surface ? hit.point.clone() : cam.clone().addScaledVector(direction, range + cameraOffset);
    const offset = target.clone().sub(eyeOrigin);
    const validDistance = offset.length() >= 0.25 && offset.dot(direction) >= 0.12;
    if (validDistance) direction.copy(offset).normalize();
    const eyeHit = validDistance ? sweepRayFirstSolid(this.physics, eyeOrigin, direction, Math.min(range, offset.length()), eye, body) : null;
    const blocked = !!eyeHit && eyeHit.collider.handle !== (surface ? hit?.collider.handle : undefined) &&
      eyeHit.distance < Math.min(range, offset.length()) - 0.16;
    if (blocked) target.copy(eyeHit.point);
    const orbRadius = (technique === 'purple' ? 0.23 + charge * 0.42 : 0.16 + charge * 0.26) *
      Math.sqrt(this.outputScale(technique));
    const origin = eyeOrigin.clone().addScaledVector(direction, 0.88 + orbRadius * 0.74);
    origin.y -= 0.20;
    const approach = origin.clone().sub(eyeOrigin);
    const obstruction = this.castOrb(eyeOrigin, approach.clone().normalize(), orbRadius, approach.length());
    const castDirection = target.clone().sub(origin);
    const aimedForward = castDirection.dot(direction) > 0.1;
    if (aimedForward) direction.copy(castDirection).normalize();
    return { origin, target, direction, orbRadius, valid: validDistance && aimedForward && !blocked && !obstruction,
      surface, stopLabel: obstruction ? 'Not enough room to cast' : undefined };
  }

  public update(dt: number): void {
    this.age += dt;
    this.castAge += dt;
    if (this.feedback && this.age >= this.feedbackUntil) this.feedback = undefined;
    if (!this.aiming) return;
    this.aiming.age = Math.min(this.chargeTime(this.technique), this.aiming.age + dt);
    const charge = this.charge();
    const size = this.previewSize(this.technique, charge);
    const aim = this.aim(this.technique, size.range, charge);
    this.preview = aim;
    if (!aim.valid) return;
    if (this.technique === 'blue' || (this.technique === 'red' && !this.aiming.alternate && this.aiming.age > 0.16)) {
      const hit = this.castOrb(aim.origin, aim.direction, aim.orbRadius, size.range);
      aim.target.copy(aim.origin).addScaledVector(aim.direction, hit?.time_of_impact ?? size.range);
      aim.surface = !!hit;
    }
    if (this.technique === 'purple') {
      const blocker = this.castOrb(aim.origin, aim.direction, aim.orbRadius, size.range, (collider) =>
        !this.physics.isTerrain(collider) && !this.physics.actors?.fromCollider(collider) &&
        this.physics.interactionBlocker(collider) !== undefined);
      const ground = sweepRayFirstSolid(this.physics, aim.origin, aim.direction, size.range, this.player.getCollider(), this.player.getBody());
      const protectedGround = ground?.isTerrain && isTerrainUneditableAt(ground.point.x, ground.point.z);
      const stop = Math.min(size.range, blocker?.time_of_impact ?? Infinity, protectedGround ? ground.distance : Infinity);
      aim.target.copy(aim.origin).addScaledVector(aim.direction, stop);
      aim.surface = false;
      if (stop < size.range) aim.stopLabel = protectedGround && ground.distance === stop ?
        'Protected ground ahead' : blocker ? this.physics.interactionBlocker(blocker.collider) : undefined;
    }
  }

  private show(message: string): void {
    this.feedback = message;
    this.feedbackUntil = this.age + 1.65;
  }

  private emit(technique: SpatialEffect, position: THREE.Vector3, direction: THREE.Vector3, radius: number,
    style: SpatialEvent['style'], end?: THREE.Vector3): void {
    if (this.events.length < 24) this.events.push({
      technique, position: position.clone(), direction: direction.clone(), radius, style, end: end?.clone(),
    });
  }

  private commit(cast: Cast): void {
    const settings = { ...this.settings() };
    const charge = this.charge(cast);
    const size = this.previewSize(cast.technique, charge, settings, cast.alternate);
    const aim = this.aim(cast.technique, size.range, charge);
    if (!aim.valid) {
      this.show(aim.stopLabel ?? 'Cast is blocked');
      this.cue('blocked', aim.origin, 0.5);
      return;
    }
    const selected = this.outputScale(cast.technique);
    const efficiency = this.power ? this.power((cast.technique === 'purple' ? 1.65 : cast.technique === 'blue' ? .85 : 1)
      * (.7 + charge * .6) * (0.25 + 0.75 * selected)) : 1;
    if (efficiency === undefined) return;
    const output = selected * efficiency;
    size.radius *= Math.sqrt(efficiency);
    settings.blueStrength *= output;
    settings.redStrength *= output;
    this.castAge = 0;
    this.castAction = cast.technique;
    const { origin, direction } = aim;
    if (cast.technique === 'blue') {
      this.endBlueField();
      this.blue = {
        position: origin, direction, radius: size.radius, remaining: size.range, orbRadius: aim.orbRadius,
        speed: THREE.MathUtils.lerp(34, 56, charge) * (0.55 + selected * 0.45), charge, settings,
        fieldDuration: THREE.MathUtils.lerp(Math.min(1.5, settings.blueDuration), settings.blueDuration, charge) * (0.5 + selected * 0.5),
      };
      this.emit('blue', origin, direction, aim.orbRadius, 'wake');
      this.cue('blue-launch', origin, 0.56 + charge * 0.37);
    } else if (cast.technique === 'red') {
      if (cast.alternate || cast.age <= 0.16) {
        this.repulse(origin, direction, size.radius,
          settings, charge, cast.alternate ? 'radial' : 'cone');
      } else {
        this.red = { position: origin, direction, radius: size.radius, remaining: size.range, orbRadius: aim.orbRadius,
          speed: THREE.MathUtils.lerp(settings.redSpeed * 0.5, settings.redSpeed, charge) * (0.55 + selected * 0.45), charge, settings };
        if (settings.redRecoil) this.player.applyExternalImpulse(direction.clone().multiplyScalar(-2.8 - charge * 5));
        this.cue('red-launch', origin, 0.62 + charge * 0.38);
      }
    } else {
      this.purple = { position: origin, direction, radius: size.radius, remaining: size.range,
        orbRadius: aim.orbRadius, speed: (45 + charge * 20) * (0.55 + selected * 0.45),
        output, charge, settings, budget: { pieces: Math.ceil(CONFIG.slicer.maxNewPiecesPerCast * (0.55 + output * 1.8)),
          work: (65 + charge * 420) * (0.18 + output * 0.82) },
        ejected: new Set(), hitActors: new Set(), wakeTime: 0, distance: 0, stalled: 0 };
      this.emit('purple', origin, direction, aim.orbRadius, 'pulse');
      this.cue('purple-launch', origin, 0.73 + charge * 0.27);
    }
  }

  private targets(center: THREE.Vector3, radius: number): SpatialTarget[] {
    const found = new Map<number, SpatialTarget>();
    this.physics.world.intersectionsWithShape(center, IDENTITY, new RAPIER.Ball(radius), (collider) => {
      const entity = this.physics.getEntityByCollider(collider);
      if (!entity || entity.temporallyFrozen || this.physics.getHeldEntityId() === entity.id) return true;
      const projection = collider.projectPoint(center, false);
      if (!projection) return true;
      const point = new THREE.Vector3().copy(projection.point);
      const distance = projection.isInside ? 0 : point.distanceTo(center);
      if ((found.get(entity.id)?.distance ?? Infinity) > distance) found.set(entity.id, { entity, collider, point, distance });
      return found.size < 100;
    }, SOLIDS);
    return Array.from(found.values()).sort((a, b) => a.distance - b.distance || a.entity.id - b.entity.id).slice(0, 56);
  }

  private visible(center: THREE.Vector3, target: SpatialTarget): boolean {
    return hasLineOfSight(this.physics, center, target.point, {
      playerBody: this.player.getBody(), targetEntityId: target.entity.id, staticOnly: true,
    });
  }

  private blueAcceleration(distance: number, field: BlueField): number {
    const edge = THREE.MathUtils.clamp(distance / field.radius, 0, 1);
    return field.strength * (1 - edge * edge) ** 2 * THREE.MathUtils.smoothstep(distance, 0.35, 1.45);
  }

  private stepBlueShot(shot: BlueShot, dt: number): void {
    const length = Math.min(shot.speed * dt, shot.remaining);
    const hit = this.castOrb(shot.position, shot.direction, shot.orbRadius, length);
    if (!hit && shot.remaining > length) {
      shot.position.addScaledVector(shot.direction, length);
      shot.remaining -= length;
      return;
    }
    const distance = hit ? Math.max(0, hit.time_of_impact - .045) : length;
    const center = shot.position.addScaledVector(shot.direction, distance);
    this.blue = undefined;
    this.field = { center, radius: shot.radius, remaining: shot.fieldDuration,
      strength: THREE.MathUtils.lerp(30, 84, shot.charge) * shot.settings.blueStrength, damageTimer: 0, settings: shot.settings };
    this.emit('blue', center, new THREE.Vector3(0, 1, 0), shot.radius, 'pulse');
    this.cue('converge', center, 0.55 + shot.charge * 0.45);
  }

  private endBlueField(): void {
    if (!this.field) return;
    this.emit('blue', this.field.center, new THREE.Vector3(0, 1, 0), this.field.radius * 0.3, 'stop');
    this.field = undefined;
  }

  private stepBlue(field: BlueField, dt: number): void {
    field.damageTimer -= dt;
    const stress = field.settings.blueStructure && field.damageTimer <= 0;
    let damageAttempts = 0;
    if (stress) field.damageTimer = 0.2;
    this.physics.visitActors(field.center, field.radius, (actor, outward, falloff) => {
      const force = Math.min(65, this.blueAcceleration((1 - falloff) * field.radius, field));
      this.physics.actors?.hit(actor, outward.multiplyScalar(-force * dt), 0);
    }, { occlusion: field.settings.blueOcclusion, exclude: this.player.getCollider() });
    for (const item of this.targets(field.center, field.radius)) {
      const { entity, collider, point, distance } = item;
      if (field.settings.blueOcclusion && !this.visible(field.center, item)) continue;
      const toward = field.center.clone().sub(entity.body.worldCom());
      const length = toward.length();
      if (length <= 0.001) continue;
      toward.divideScalar(length);
      const acceleration = this.blueAcceleration(Math.max(distance, Math.min(length * 0.58, 1.7)), field);
      if (entity.isFixed && acceleration > 24 && stress && damageAttempts < 3) {
        const outward = point.clone().sub(field.center).normalize();
        if (outward.lengthSq() < 0.01) continue;
        damageAttempts++;
        this.physics.resolveImpact({ source: 'spatial-blue', collider, position: point, normal: outward.clone().negate(),
          velocity: outward.multiplyScalar(Math.min(46, 13 + acceleration * 0.24)), sourceMass: 4.8,
          radius: 0.31 + Math.min(acceleration / 155, 0.7), fresh: true, suppressPush: true });
      } else if (entity.body.isDynamic()) {
        const mass = getEntityMass(entity);
        const inward = toward.dot(entity.body.linvel());
        const soft = 1 - THREE.MathUtils.smoothstep(length, 0.68, 2.7);
        const dv = (Math.min(acceleration, 1400 / mass) - Math.max(0, inward) * soft * 8) * dt;
        if (Math.abs(dv) > 0.002) applyBoundedImpulse(entity, toward.multiplyScalar(dv * mass), undefined, 4, 35);
      }
    }
    if (field.settings.blueSelf) {
      const pos = this.player.getCenterPos();
      const force = field.center.clone().sub(pos);
      if (!field.settings.blueOcclusion || hasLineOfSight(this.physics, field.center, pos, { playerBody: this.player.getBody(), staticOnly: true })) {
        this.player.applyExternalImpulse(force.normalize().multiplyScalar(Math.min(22, this.blueAcceleration(pos.distanceTo(field.center), field)) * dt));
      }
    }
    this.water.applySpatialFlow(field.center, field.radius, -field.strength * dt * 0.26);
    field.remaining -= dt;
    if (field.remaining <= 0) this.endBlueField();
  }

  private repulse(center: THREE.Vector3, forward: THREE.Vector3, radius: number, settings: LimitlessSettings,
    charge: number, pattern: 'cone' | 'radial' | 'impact', hitEntity?: SliceableEntity, recoil = true): void {
    const cone = Math.cos(THREE.MathUtils.degToRad(settings.redCone));
    this.physics.visitActors(center, radius, (actor, outward, falloff) => {
      const force = Math.min(38, settings.redStrength * (33 + charge * 27) * falloff ** 1.65);
      this.physics.actors?.hit(actor, outward.addScaledVector(forward, .36).add(new THREE.Vector3(0, .14, 0))
        .normalize().multiplyScalar(force), Math.min(80, force * 2.25), center,
        { kind: 'spatial', faction: 'player', technique: 'red' });
    }, { direction: pattern === 'cone' ? forward : undefined, cosine: cone, exclude: this.player.getCollider() });
    // Resolve cover before damage. Only subsequent physical impacts travel through a new breach.
    const targets = this.targets(center, radius).flatMap((item) => {
      const radial = item.point.clone().sub(center);
      if (radial.lengthSq() < 0.003) radial.copy(item.entity.body.worldCom()).sub(center);
      if (radial.lengthSq() < 0.003 || item.entity === hitEntity) radial.copy(forward);
      radial.normalize();
      if (pattern === 'cone' && radial.dot(forward) < cone) return [];
      if (!this.visible(center, item)) return [];
      return [{ ...item, radial }];
    });
    let fractures = 0;
    for (const { entity, collider, point, distance, radial } of targets) {
      const falloff = (1 - THREE.MathUtils.clamp(distance / radius, 0, 1)) ** 1.65;
      const force = settings.redStrength * (pattern === 'cone' ? 38 : 43 + charge * 37) * falloff;
      const direction = radial.clone().addScaledVector(forward, pattern === 'cone' ? 0.78 : pattern === 'impact' ? 0.27 : 0).normalize();
      if (settings.redStructure && force > (entity.isFixed ? 24 : 41) && fractures < 3) {
        fractures++;
        const result = this.physics.resolveImpact({ source: 'spatial-red', collider, position: point, normal: radial.clone().negate(),
          velocity: direction.clone().multiplyScalar(Math.min(110, 15 + force * 0.86)), sourceMass: 7 + charge * 9,
          radius: 0.35 + Math.min(force * 0.012, 1.7), fresh: true, suppressPush: true });
        if (result.outcome === 'fracture') continue;
      }
      if (entity.body.isDynamic()) {
        const mass = getEntityMass(entity);
        const speed = Math.min(55, force, 380 / mass);
        const lever = point.clone().sub(entity.body.worldCom()).clampLength(0, 0.52).add(entity.body.worldCom());
        applyBoundedImpulse(entity, direction.multiplyScalar(mass * speed), lever, 55, 64);
      }
    }
    if (recoil && settings.redRecoil) this.player.applyExternalImpulse(forward.clone().multiplyScalar(-2.8 - charge * 5));
    this.water.applySpatialFlow(center, radius, 3 + charge * 5, pattern === 'cone' ? forward : undefined, cone);
    if (waterAt(center.x, center.z) && center.y < 3.2) this.arena.splash(center, 0.7 + charge * 0.3);
    this.emit('red', center, forward, radius, 'pulse');
    this.cue('repulse', center, 0.68 + charge * 0.32);
  }

  private castOrb(position: THREE.Vector3, direction: THREE.Vector3, radius: number, length: number,
    filter?: (collider: RAPIER.Collider) => boolean) {
    return this.physics.world.castShape(position, IDENTITY, direction, new RAPIER.Ball(radius), 0, length, true,
      SOLIDS, undefined, this.player.getCollider(), this.player.getBody(), filter);
  }

  private stepRed(shot: SpatialShot, dt: number): void {
    const length = Math.min(shot.speed * dt, shot.remaining);
    const hit = this.detonate ? null : this.castOrb(shot.position, shot.direction, shot.orbRadius, length);
    if (!hit && !this.detonate && shot.remaining > length) {
      shot.position.addScaledVector(shot.direction, length);
      shot.remaining -= length;
      return;
    }
    const distance = this.detonate ? 0 : hit?.time_of_impact ?? length;
    const center = shot.position.clone().addScaledVector(shot.direction, Math.max(0, distance - 0.045));
    const target = hit ? this.physics.getEntityByCollider(hit.collider) : undefined;
    this.red = undefined;
    this.detonate = false;
    this.repulse(center, shot.direction, shot.radius, shot.settings, shot.charge, hit ? 'impact' : 'radial', target, false);
  }

  public purpleBoreRadius(shot: PurpleShot): number {
    return THREE.MathUtils.lerp(shot.orbRadius, shot.radius, THREE.MathUtils.smoothstep(shot.distance, 0, 0.75));
  }

  private stopPurple(position: THREE.Vector3, shot: PurpleShot, reason?: string): void {
    this.emit('purple', position, shot.direction, this.purpleBoreRadius(shot), 'stop');
    if (reason) {
      this.show(reason === 'Unregistered collider' ? 'Purple met a solid surface' :
      reason === 'Body is controlled by another system' ? 'That target is secured' : reason);
      this.cue('blocked', position, 0.82);
    }
    this.purple = undefined;
  }

  private trench(shot: PurpleShot, end: THREE.Vector3, length: number, radius: number): string | undefined {
    const { position, direction } = shot;
    const ground = this.physics.world.castShape(position, IDENTITY, direction, new RAPIER.Ball(radius * 0.93),
      0, length, true, SOLIDS, undefined, undefined, undefined, (collider) => this.physics.isTerrain(collider));
    if (!ground) return undefined;
    const axisHit = this.physics.world.castRay(new RAPIER.Ray(position, direction), length + 0.08, true,
      SOLIDS, undefined, undefined, undefined, (collider) => this.physics.isTerrain(collider));
    if (end.y < getTerrainHeight(end.x, end.z) - Math.min(0.65, radius * 0.4)) return 'Purple met solid ground';
    const middle = position.clone().lerp(end, 0.5);
    if (shot.budget.work < 2.5) return axisHit ? 'Purple lost the force to keep cutting' : undefined;
    const segment = end.clone().sub(position);
    const horizontalLengthSq = segment.x ** 2 + segment.z ** 2;
    const boreRadius = radius + 0.18;
    const result = this.arena.editTerrain({
      x: middle.x, z: middle.z, radius: boreRadius + length * 0.5, deltaY: -radius,
      safetyCollider: this.player.getCollider(),
      profile: (x, z, height) => {
        const t = horizontalLengthSq > 1e-5 ?
          THREE.MathUtils.clamp(((x - position.x) * segment.x + (z - position.z) * segment.z) / horizontalLengthSq, 0, 1) : 1;
        const side = Math.hypot(x - position.x - segment.x * t, z - position.z - segment.z * t);
        if (side >= boreRadius) return 0;
        const cutHeight = position.y + segment.y * t - Math.sqrt(boreRadius ** 2 - side ** 2) - 0.16;
        return Math.max(-radius * 1.3, Math.min(0, cutHeight - height)) *
          (1 - THREE.MathUtils.smoothstep(side, boreRadius * 0.79, boreRadius));
      },
    });
    if (result.ok) shot.budget.work -= Math.min(4, result.editedSamples * 0.16);
    if (getTerrainHeight(end.x, end.z) > end.y - 0.05 || (axisHit && !result.ok)) {
      return result.ok ? 'Purple met solid ground' : 'Purple met protected ground';
    }
    return undefined;
  }

  private purpleCarveSpan(shot: PurpleShot, entity: SliceableEntity, collider: RAPIER.Collider,
    carveEnd: THREE.Vector3, frontier: THREE.Vector3, radius: number): { end: THREE.Vector3; resistance: number } {
    const direct = { end: carveEnd, resistance: 1 };
    if (!entity.isFixed || collider.shape.type !== RAPIER.ShapeType.Cuboid || Math.abs(shot.direction.y) > .12) {
      return direct;
    }
    const half = collider.halfExtents();
    const normal = new THREE.Vector3(0, 1, 0).applyQuaternion(new THREE.Quaternion().copy(collider.rotation()));
    if (half.y > .38 || Math.min(half.x, half.z) < 1.7 || normal.y < .96) return direct;

    // A shallow floor graze would otherwise make a new end cap for every tick.
    // Cut the continuous stretch of the same slab, stopping before the next solid obstacle.
    const minDistance = shot.position.distanceTo(carveEnd);
    const reach = Math.min(shot.remaining, 22, Math.hypot(half.x, half.z) * 2);
    if (reach <= minDistance) return direct;
    const obstruction = this.physics.world.castRay(new RAPIER.Ray(shot.position, shot.direction), reach, true,
      SOLIDS, undefined, this.player.getCollider(), this.player.getBody(), (candidate) =>
        !this.physics.isTerrain(candidate) && this.physics.getEntityByCollider(candidate)?.id !== entity.id);
    const distance = Math.max(minDistance, (obstruction?.timeOfImpact ?? reach) - radius * .75);
    const surface = collider.projectPoint(frontier, false);
    const contactDepth = surface ? 1 - frontier.distanceTo(new THREE.Vector3().copy(surface.point)) / radius : 1;
    const resistance = THREE.MathUtils.lerp(.32, 1, THREE.MathUtils.smoothstep(contactDepth, .15, .68));
    return { end: shot.position.clone().addScaledVector(shot.direction, distance), resistance };
  }

  private stepPurple(shot: PurpleShot, dt: number): void {
    const { position, direction } = shot;
    const radius = this.purpleBoreRadius(shot);
    const length = Math.min(shot.speed * dt, shot.remaining);
    const end = position.clone().addScaledVector(direction, length);
    const ignored = new Set<number>();
    const ball = new RAPIER.Ball(radius * 0.95);
    // A sphere first contacts a target with its rounded leading edge. Extend the
    // carve's flat end into the next tick so a thin forward cap cannot reblock
    // the same shot. The sweep still determines which targets are reachable.
    const carveEnd = end.clone().addScaledVector(direction, Math.min(0.8, length));
    let cuts = 0;
    for (let attempt = 0; attempt < 12; attempt++) {
      const hit = this.physics.world.castShape(position, IDENTITY, direction, ball, 0, length, true, SOLIDS, undefined,
        this.player.getCollider(), this.player.getBody(), (collider) => {
          if (this.physics.isTerrain(collider)) return false;
          const actor = this.physics.actors?.fromCollider(collider);
          if (actor) return !shot.hitActors.has(actor.key);
          const entity = this.physics.getEntityByCollider(collider);
          return !entity || (!ignored.has(entity.id) && !shot.ejected.has(entity.id));
        });
      if (!hit) break;
      const frontier = position.clone().addScaledVector(direction, hit.time_of_impact);
      const actor = this.physics.actors?.fromCollider(hit.collider);
      if (actor) {
        shot.hitActors.add(actor.key);
        this.physics.actors?.hit(actor, direction.clone().multiplyScalar((18 + shot.charge * 14) * shot.output),
          (92 + shot.charge * 38) * shot.output, position, { kind: 'spatial', faction: 'player', technique: 'purple' });
        if (attempt === 11) return;
        continue;
      }
      const entity = this.physics.getEntityByCollider(hit.collider);
      const blocker = this.physics.interactionBlocker(hit.collider);
      if (!entity || blocker) {
        this.stopPurple(frontier, shot, blocker ?? 'Purple met a solid surface');
        return;
      }
      if (cuts >= 2) return;
      const point = hit.collider.projectPoint(frontier, false)?.point ?? frontier;
      const hitPoint = new THREE.Vector3().copy(point);
      const span = this.purpleCarveSpan(shot, entity, hit.collider, carveEnd, frontier, radius);
      let result = this.physics.carveSpatialCorridor(entity, position, span.end, direction, radius,
        shot.settings.purpleMode, shot.budget, hitPoint, span.resistance);
      if (span.end !== carveEnd && (result.status === 'budget' || result.status === 'blocked' || result.status === 'busy')) {
        result = this.physics.carveSpatialCorridor(entity, position, carveEnd, direction, radius,
          shot.settings.purpleMode, shot.budget, hitPoint, span.resistance);
      }
      if (result.status === 'busy') {
        shot.stalled += dt;
        if (shot.stalled >= 0.75) this.stopPurple(frontier, shot, `Physics limits blocked ${entity.label ?? entity.kind}`);
        else this.show('Too much loose debris for Purple to continue');
        return;
      }
      if (result.status === 'blocked' || result.status === 'budget') {
        this.stopPurple(frontier, shot, result.status === 'budget' ? 'Purple lost the force to keep cutting' : 'This material resisted the bore');
        return;
      }
      ignored.add(entity.id);
      if (result.status === 'cut') {
        shot.stalled = 0;
        cuts++;
        for (const child of result.ejected) shot.ejected.add(child.id);
        for (const child of result.children) {
          ignored.add(child.id);
          if (!child.body.isDynamic()) continue;
          const radial = child.currPos.clone().sub(frontier);
          radial.addScaledVector(direction, -radial.dot(direction)).normalize().addScaledVector(direction, 0.52).normalize();
          applyBoundedImpulse(child, radial.multiplyScalar(getEntityMass(child) * (8 + shot.output * 12)), undefined, 20, 42);
        }
        this.emit('purple', hitPoint, direction, radius * 0.85, 'rim');
        if (shot.wakeTime <= 0) {
          this.cue('carve', frontier, 0.7 + shot.charge * 0.3);
          shot.wakeTime = 0.13;
        }
      }
      if (attempt === 11 && cuts > 0) return;
    }
    const terrain = this.trench(shot, end, length, radius);
    if (terrain) {
      this.stopPurple(position, shot, terrain);
      return;
    }
    this.emit('purple', position, direction, radius, 'wake', end);
    shot.wakeTime -= dt;
    shot.position.copy(end);
    shot.remaining -= length;
    shot.distance += length;
    shot.stalled = 0;
    if (shot.remaining < 0.001) this.stopPurple(end, shot);
  }

  public step(dt: number): void {
    if (this.pending) {
      const cast = this.pending;
      this.pending = undefined;
      if (this.physics.getHeldEntityId() === null) this.commit(cast);
    }
    if (this.field) this.stepBlue(this.field, dt);
    if (this.blue) this.stepBlueShot(this.blue, dt);
    if (this.red) this.stepRed(this.red, dt);
    if (this.purple) this.stepPurple(this.purple, dt);
    this.collectInfinity(dt);
  }

  private collectInfinity(dt: number): void {
    this.infinityContacts.length = 0;
    if (!this.infinity) return;
    const player = this.player.getCollider();
    const settings = this.settings();
    const search = INFINITY_OUTER + Math.max(2.8, dt * 205);
    const capsule = player.shape as RAPIER.Capsule;
    const candidates = new Map<number, typeof this.infinityContacts[number]>();
    this.physics.world.intersectionsWithShape(player.translation(), player.rotation(),
      new RAPIER.Capsule(capsule.halfHeight, capsule.radius + search), (collider) => {
        const entity = this.physics.getEntityByCollider(collider);
        if (!entity?.body.isDynamic() || entity.temporallyFrozen || this.physics.getHeldEntityId() === entity.id ||
          (!settings.infinityDebris && entity.isFragment && entity.assembly.volume < 0.06)) return true;
        const contact = player.contactCollider(collider, search);
        if (!contact || contact.distance < 0.065) return true;
        if ((candidates.get(entity.id)?.contact.distance ?? Infinity) > contact.distance) {
          candidates.set(entity.id, { entity, collider, contact });
        }
        return candidates.size < 80;
      }, SOLIDS | RAPIER.QueryFilterFlags.ONLY_DYNAMIC);
    this.infinityContacts = Array.from(candidates.values())
      .sort((a, b) => a.contact.distance - b.contact.distance || a.entity.id - b.entity.id).slice(0, 40);
  }

  public limitTravel = (travel: RAPIER.Vector, dt: number): void => {
    for (const { entity, contact } of this.infinityContacts) {
      if (contact.distance > INFINITY_OUTER) continue;
      const toward = new THREE.Vector3().copy(contact.normal1);
      const approaching = toward.dot(travel);
      if (approaching <= 0) continue;
      const outwardSpeed = Math.max(0, toward.dot(entity.body.linvel()));
      const yieldSpeed = getEntityMass(entity) < 8 ? 1.65 : 0;
      const allowed = (approachAllowance(contact.distance, approaching / dt) + outwardSpeed + yieldSpeed) * dt;
      const excess = Math.max(0, approaching - Math.min(allowed, Math.max(0, contact.distance - INFINITY_GAP) * 0.88));
      travel.x -= toward.x * excess;
      travel.y -= toward.y * excess;
      travel.z -= toward.z * excess;
    }
  };

  public resistApproach(dt: number): void {
    if (!this.infinity) return;
    const body = this.player.getBody();
    const playerVelocity = new THREE.Vector3().copy(body.nextTranslation()).sub(body.translation()).divideScalar(dt);
    for (const { entity, collider, contact } of this.infinityContacts) {
      const away = new THREE.Vector3().copy(contact.normal1);
      const velocity = new THREE.Vector3().copy(entity.body.linvel());
      const omega = new THREE.Vector3().copy(entity.body.angvel());
      const gap = contact.distance;
      const angularSpeed = omega.length();
      if (gap > INFINITY_GAP && angularSpeed > 1.8 &&
        gap - INFINITY_GAP < angularSpeed * dt * entity.assembly.boundingRadius + 0.2) {
        // A different corner can become the leading point as a long body turns.
        const turn = new THREE.Quaternion().setFromAxisAngle(omega.clone().divideScalar(angularSpeed), angularSpeed * dt);
        const com = entity.body.worldCom();
        const center = new THREE.Vector3().copy(collider.translation()).sub(com).applyQuaternion(turn).add(com)
          .addScaledVector(velocity, dt).addScaledVector(playerVelocity, -dt);
        const rotation = new THREE.Quaternion().copy(collider.rotation()).premultiply(turn);
        const predicted = this.player.getCollider().contactShape(collider.shape, center, rotation, INFINITY_GAP);
        if (predicted && predicted.distance < INFINITY_GAP - 0.035) {
          const fraction = (gap - INFINITY_GAP) / Math.max(gap - predicted.distance, 0.001);
          omega.multiplyScalar(THREE.MathUtils.clamp(fraction, 0, 1));
          entity.body.setAngvel(omega, true);
        }
      }
      const rotationalAxis = new THREE.Vector3().copy(contact.point2).sub(entity.body.worldCom()).cross(away);
      const angularApproach = -omega.dot(rotationalAxis);
      const gravity = CONFIG.physics.gravity.y * entity.body.gravityScale() * dt * away.y;
      const closing = -velocity.dot(away) - gravity + playerVelocity.dot(away) + angularApproach;
      if (closing <= 0.05) continue;
      if (gap - closing * dt > INFINITY_OUTER) continue;
      const allowed = Math.min(
        approachAllowance(Math.max(INFINITY_GAP, gap - closing * dt), closing), Math.max(0, gap - INFINITY_GAP) / dt * 0.89);
      const adjustment = closing - allowed;
      if (adjustment <= 0.025) continue;
      const angularCorrection = Math.max(0, Math.min(adjustment * 0.75, angularApproach));
      if (angularCorrection > 0.02 && rotationalAxis.lengthSq() > 1e-5) {
        entity.body.setAngvel(omega.addScaledVector(rotationalAxis, angularCorrection / rotationalAxis.lengthSq()), true);
      }
      const yieldSpeed = getEntityMass(entity) < 8 ? Math.min(2.2, Math.max(0, playerVelocity.dot(away))) : 0;
      const movement = Math.min(adjustment - angularCorrection, Math.max(0, -velocity.dot(away) - gravity) + yieldSpeed);
      if (movement > 0.015) entity.body.setLinvel(velocity.addScaledVector(away, movement), true);
      if (adjustment > 0.4 && this.age >= this.rippleAt) {
        this.rippleAt = this.age + 0.14;
        const point = new THREE.Vector3().copy(contact.point1).addScaledVector(away, Math.min(gap, 0.95));
        this.emit('infinity', point, away, Math.min(1.0, 0.27 + adjustment * 0.035), 'ripple');
        if (adjustment > 1.25) this.cue('resist', point, Math.min(0.8, 0.28 + adjustment * 0.045));
      }
    }
  }
}
