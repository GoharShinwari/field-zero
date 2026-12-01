import * as THREE from 'three';
import { cloneCharacterModel, LoadedCharacterAssets } from './assetLoader';
import { findFootLinks, FootLink } from './characterMotion';
import { CONFIG } from './config';
import { FlightMotion } from './flight';
import { CarryWeightClass, SuperSpeedMotion } from './superSpeed';

export interface ElementalPoseInput {
  ability: 'telekinesis' | 'fire' | 'air' | 'earth' | 'water' | 'portals' | 'size' | 'lightning' | 'explosion' | 'time' | 'matter' | 'limitless';
  action: 'idle' | 'hold' | 'group' | 'field' | 'jab' | 'stream' | 'arc' | 'wave' | 'gust' | 'shield' | 'vortex' | 'hop' | 'shot' | 'boulder' | 'wall' | 'pillar' | 'draw' | 'whip' | 'jet' | 'freeze' | 'aim' | 'open' | 'grow' | 'shrink' | 'snap' | 'strike' | 'pulse' | 'blast' | 'detonate' | 'stop' | 'rewind' | 'repair';
  age: number;
  holdBlend: number;
  twoHanded?: boolean;
}

export interface CharacterMotionInput {
  horizSpeed: number;
  maxRunSpeed: number;
  strafe?: number;
  backward?: boolean;
  lockedFacing?: boolean;
  grounded: boolean;
  verticalVel: number;
  dormant?: boolean;
  inFocus: boolean;
  castTriggerAge: number;
  meleeAge?: number;
  meleeKick?: boolean;
  hitAge?: number;
  hitWeight?: number;
  guardAge?: number;
  defeated?: boolean;
  aimPitch: number;
  castAngleRad: number;
  scale?: number;
  flight?: FlightMotion;
  spectralDrift?: boolean;
  spectralStill?: boolean;
  spectralReducedMotion?: boolean;
  superSpeed?: SuperSpeedMotion;
  carryWeight?: CarryWeightClass;
  teleportAim?: boolean;
  teleportTriggerAge?: number;
  swapAim?: boolean;
  swapTriggerAge?: number;
  elementalPose?: ElementalPoseInput;
}

type AnimState = 'idle' | 'dormant' | 'walk' | 'run' | 'strafe' | 'sprint' | 'jump_up' | 'fall' | 'land' | 'focus' | 'cast' | 'brake' | 'punch';

export class SorcererCharacter {
  public readonly root = new THREE.Group();

  private model!: THREE.Group;
  private mixer!: THREE.AnimationMixer;
  private actions = new Map<string, THREE.AnimationAction>();
  private currentAction: THREE.AnimationAction | null = null;
  private currentState: AnimState = 'idle';

  private castHandBone: THREE.Object3D | null = null;
  private chestBone: THREE.Object3D | null = null;
  private headBone: THREE.Object3D | null = null;
  private upperArmRBone: THREE.Object3D | null = null;
  private lowerArmRBone: THREE.Object3D | null = null;
  private wristRBone: THREE.Object3D | null = null;

  private focusPoseBlend = 0;
  private teleportAimBlend = 0;
  private swapAimBlend = 0;
  private elementalBlend = 0;
  private wasGrounded = true;
  private landTimer = 0;
  private airborneTime = 0;
  private peakAirFallSpeed = 0;
  private readonly flightPivot = new THREE.Group();
  private readonly flightBones = new Map<string, {
    bone: THREE.Object3D; rest: THREE.Quaternion; animated: THREE.Quaternion; axis: THREE.Vector3;
  }>();
  private flightBlend = 0;
  private speedBlend = 0;
  private carryBlend = 0;
  private carrySupportBlend = 0;
  private feet: (FootLink & { animatedPosition: THREE.Vector3 })[] = [];
  private readonly anklePosition = new THREE.Vector3();
  private flightClock = 0;
  private spectralClock = 0;
  private spectralBlend = 0;
  private readonly limbDirection = new THREE.Vector3();
  private readonly restDirection = new THREE.Vector3();
  private readonly boneTarget = new THREE.Quaternion();
  private readonly boneOffset = new THREE.Quaternion();
  private readonly poseEuler = new THREE.Euler();
  private readonly parentOrientation = new THREE.Quaternion();
  private readonly poseOrientation = new THREE.Quaternion();
  private readonly wristBase = new THREE.Quaternion();
  private readonly sourceAssets: LoadedCharacterAssets;

  constructor(assets: LoadedCharacterAssets) {
    this.sourceAssets = assets;
    this.initFromAssets(assets);
  }

  public getSourceAssets(): LoadedCharacterAssets {
    return this.sourceAssets;
  }

  public copyVisualPoseTo(targetModel: THREE.Group): void {
    targetModel.position.copy(this.model.position);
    targetModel.scale.copy(this.model.scale);
    const pivot = targetModel.parent;
    if (pivot) {
      pivot.position.copy(this.flightPivot.position);
      pivot.rotation.copy(this.flightPivot.rotation);
    }
    const sourceBones = new Map<string, THREE.Object3D>();
    this.model.traverse((obj) => {
      if (obj.name) sourceBones.set(obj.name, obj);
    });
    targetModel.traverse((obj) => {
      if (!obj.name) return;
      const src = sourceBones.get(obj.name);
      if (src) {
        obj.position.copy(src.position);
        obj.quaternion.copy(src.quaternion);
      }
    });
  }

  private initFromAssets(assets: LoadedCharacterAssets): void {
    this.model = cloneCharacterModel(assets.model);

    // Fit the authored character to the gameplay capsule and retain the rig proportions.
    this.model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(this.model);
    const height = Math.max(0.5, box.max.y - box.min.y);
    const targetHeight = 1.72;
    const scale = targetHeight / height;
    this.model.scale.setScalar(scale);
    this.flightPivot.position.y = 0.8;
    this.model.position.y = -box.min.y * scale - this.flightPivot.position.y;
    this.flightPivot.add(this.model);
    this.root.add(this.flightPivot);

    let castSlot: THREE.Object3D | null = null;
    let castHand: THREE.Object3D | null = null;
    this.model.traverse((obj) => {
      const name = obj.name.toLowerCase().replaceAll('.', '');
      if (name === 'handslotr') castSlot = obj;
      if (name === 'handr') castHand = obj;
      if (!this.chestBone && name === 'chest') this.chestBone = obj;
      if (!this.headBone && name === 'head') this.headBone = obj;
      if (!this.upperArmRBone && name === 'upperarmr') this.upperArmRBone = obj;
      if (!this.lowerArmRBone && name === 'lowerarmr') this.lowerArmRBone = obj;
      if (!this.wristRBone && name === 'wristr') this.wristRBone = obj;
      if (/^(head|chest|(upperarm|lowerarm|upperleg|lowerleg|foot)[lr])$/.test(name)) {
        const child = obj.children.find((item) => item instanceof THREE.Bone && item.position.lengthSq() > 1e-6);
        const axis = child ? child.position.clone().normalize() : new THREE.Vector3(0, 1, 0);
        this.flightBones.set(name, { bone: obj, rest: obj.quaternion.clone(), animated: obj.quaternion.clone(), axis });
      }

      if (obj instanceof THREE.Mesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
      }
    });
    this.castHandBone = castSlot ?? castHand ?? this.wristRBone;
    this.feet = findFootLinks(this.model).map((link) => {
      const joint = this.flightBones.get(link.shin.name.toLowerCase());
      if (joint) joint.axis.copy(link.ankleInShin).normalize();
      return { ...link, animatedPosition: link.foot.position.clone() };
    });

    this.mixer = new THREE.AnimationMixer(this.model);
    for (const clip of assets.animations) {
      if (!this.actions.has(clip.name)) {
        const action = this.mixer.clipAction(clip);
        this.actions.set(clip.name, action);
      }
    }

    this.wristBase.copy(this.wristRBone?.quaternion ?? new THREE.Quaternion());
    const idle = this.pickAction(['Idle', 'Idle_Neutral']);
    if (idle) {
      idle.play();
      this.currentAction = idle;
    }
  }

  private pickAction(names: string[]): THREE.AnimationAction | null {
    for (const n of names) {
      const a = this.actions.get(n);
      if (a) return a;
    }
    return null;
  }

  private transitionTo(
    state: AnimState,
    clipNames: string[],
    fadeSec: number,
    loopOnce = false,
    timeScale = 1.0
  ): void {
    const next = this.pickAction(clipNames);
    if (!next) return;

    if (this.currentAction === next && (this.currentState === state || !loopOnce)) {
      this.currentState = state;
      next.setEffectiveTimeScale(timeScale);
      return;
    }

    this.currentState = state;
    next.reset();
    next.enabled = true;
    next.timeScale = timeScale;
    if (loopOnce) {
      next.setLoop(THREE.LoopOnce, 1);
      next.clampWhenFinished = true;
    } else {
      next.setLoop(THREE.LoopRepeat, Infinity);
      next.clampWhenFinished = false;
    }

    if (this.currentAction && this.currentAction !== next) {
      this.currentAction.crossFadeTo(next, fadeSec, false);
    }
    next.play();
    this.currentAction = next;
  }

  public dispose(): void {
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.model);
    const skeletons = new Set<THREE.Skeleton>();
    this.model.traverse((object) => {
      if (object instanceof THREE.SkinnedMesh) skeletons.add(object.skeleton);
    });
    for (const skeleton of skeletons) skeleton.dispose();
  }

  public getCastHandWorldPosition(out = new THREE.Vector3()): THREE.Vector3 {
    this.root.updateMatrixWorld(true);
    if (this.castHandBone) {
      this.castHandBone.getWorldPosition(out);
      return out;
    }
    out.set(0.32, 1.32, 0.35).applyMatrix4(this.root.matrixWorld);
    return out;
  }

  public update(dt: number, input: CharacterMotionInput): void {
    if (!this.mixer) return;
    for (const { bone, animated } of this.flightBones.values()) bone.quaternion.copy(animated);
    this.wristRBone?.quaternion.copy(this.wristBase);
    for (const link of this.feet) link.foot.position.copy(link.animatedPosition);

    if (input.grounded) {
      if (!this.wasGrounded && (this.airborneTime > 0.14 || this.peakAirFallSpeed > 2.2)) {
        this.landTimer = this.peakAirFallSpeed > 5 ? .30 : .20;
      }
      this.airborneTime = 0;
      this.peakAirFallSpeed = 0;
    } else {
      this.airborneTime += dt;
      this.peakAirFallSpeed = Math.max(this.peakAirFallSpeed, -input.verticalVel);
    }
    this.wasGrounded = input.grounded;
    if (this.landTimer > 0) this.landTimer = Math.max(0, this.landTimer - dt);

    const castingActive = input.castTriggerAge >= 0 && input.castTriggerAge < 0.28;
    const meleeAge = input.meleeAge ?? 10;
    const melee = meleeAge < (input.meleeKick ? .34 : .24);
    const ss = input.superSpeed;
    const scale = Math.max(0.2, input.scale ?? 1);
    const scaleRoot = Math.sqrt(scale);
    const brakingPose = !!ss && ss.intent === 'brake' && input.horizSpeed > 6.5 && input.grounded;
    const trueAirborne = !input.grounded && (input.verticalVel > 1.2 || this.airborneTime > 0.13 || input.verticalVel < -2.2);
    const swapping = (input.swapTriggerAge ?? 10) < .16;
    const poweredRun = !!ss && input.grounded && input.horizSpeed > 7.4 * scaleRoot;

    if (input.defeated && input.grounded) {
      this.transitionTo('dormant', ['Crouch_Idle_Loop', 'Idle_Neutral'], .23, false, .25);
    } else if (input.dormant && input.grounded) {
      this.transitionTo('dormant', ['Crouch_Idle_Loop', 'Idle_Neutral'], .24, false, .68);
    } else if (input.flight?.active) {
      this.transitionTo('idle', ['Idle', 'Idle_Neutral'], 0.12, false, 0.45);
    } else if (input.spectralDrift || input.spectralStill) {
      this.transitionTo('idle', ['Idle_Neutral', 'Idle'], 0.22, false, 0.42);
    } else if (castingActive) {
      this.transitionTo(
        'cast',
        ['Spell_Simple_Shoot', 'Punch_Right'],
        0.05,
        true,
        1.85
      );
    } else if (input.inFocus) {
      this.transitionTo('focus', ['Spell_Simple_Idle_Loop', 'Idle_Neutral'], 0.1, false, 0.4);
    } else if (melee && !input.meleeKick && input.grounded && input.horizSpeed < 3.5 * scaleRoot) {
      this.transitionTo('punch', ['Punch_Right', 'Spell_Simple_Shoot'], .045, true, 2.45);
    } else if (ss?.wallActive) {
      const rate = THREE.MathUtils.clamp(1.25 + ss.totalSpeed / 45, 1.25, 2.0);
      this.transitionTo('run', ['Sprint_Loop', 'Run'], 0.09, false, rate);
    } else if (trueAirborne && swapping) {
      this.transitionTo('idle', ['Idle_Neutral', 'Idle'], .065);
    } else if (trueAirborne) {
      if (input.verticalVel > 1.2) {
        this.transitionTo('jump_up', ['Jump_Start', 'Idle_Neutral'], 0.1, true, 1.15);
      } else {
        this.transitionTo('fall', ['Jump_Loop', 'Idle_Neutral'], 0.14, false, 1.0);
      }
    } else if (brakingPose) {
      this.transitionTo('brake', ['Idle_Neutral'], 0.09, false, 0.65);
    } else if (this.landTimer > 0 && input.horizSpeed < 2.15 * scaleRoot) {
      this.transitionTo('land', ['Jump_Land', 'Idle_Neutral'], 0.075, true, 2.45);
    } else if (poweredRun && !input.backward && Math.abs(input.strafe ?? 0) < .82) {
      const cadence = THREE.MathUtils.lerp(1.05, 1.57, THREE.MathUtils.smoothstep(input.horizSpeed, 7, 52));
      this.transitionTo('sprint', ['Run', 'Sprint_Loop'], .17, false, cadence);
    } else if (
      input.horizSpeed > 1.0 * scaleRoot &&
      (input.lockedFacing ?? true) &&
      (input.backward || Math.abs(input.strafe ?? 0) > .72)
    ) {
      const clip = input.backward ? 'Run_Back' : (input.strafe ?? 0) > 0 ? 'Run_Right' : 'Run_Left';
      const stride = Math.max(0.35, scale);
      this.transitionTo('strafe', [clip, 'Walk'], .12, false,
        THREE.MathUtils.clamp(input.horizSpeed / (4.8 * stride), .55, 1.6));
    } else if (input.horizSpeed > 7.4 * scaleRoot) {
      const rate = THREE.MathUtils.clamp(input.horizSpeed / (6 * Math.max(.4, scale)), .75, 1.85);
      this.transitionTo('sprint', ['Run'], .12, false, rate);
    } else if (input.horizSpeed > 5.4 * scaleRoot) {
      const stride = Math.max(0.35, scale);
      const rate = ss
        ? THREE.MathUtils.lerp(1.15, 2.15, THREE.MathUtils.smoothstep(input.horizSpeed, 6, 60))
        : THREE.MathUtils.clamp(input.horizSpeed / (7.2 * stride), 0.72, 2.2);
      this.transitionTo('run', ['Run'], 0.11, false, rate);
    } else if (input.horizSpeed > 0.35 * scaleRoot) {
      const stride = Math.max(0.35, scale);
      const rate = THREE.MathUtils.clamp(input.horizSpeed / (3.8 * stride), 0.65, 2.2);
      this.transitionTo('walk', ['Walk'], 0.12, false, rate);
    } else {
      this.transitionTo('idle', ['Idle', 'Idle_Neutral'], 0.16, false, 1.0);
    }

    this.mixer.update(dt);
    for (const link of this.feet) link.animatedPosition.copy(link.foot.position);
    if (this.wristRBone) this.wristBase.copy(this.wristRBone.quaternion);
    for (const { bone, animated } of this.flightBones.values()) animated.copy(bone.quaternion);
    this.applyFlightPose(dt, input.defeated ? undefined : input.flight);
    this.applySpeedAndCarryPose(dt, input);
    this.applySpectralPose(dt, input);
    this.pinFeetToAnkles();
    if (input.defeated) {
      if (input.grounded && this.chestBone) this.addBodyOffset(this.chestBone, .24, 0, -.04);
      this.focusPoseBlend = this.teleportAimBlend = this.swapAimBlend = this.elementalBlend = 0;
      return;
    }
    if (!input.flight?.active && !input.spectralDrift && !input.dormant) {
      const hitAge = input.hitAge ?? 10;
      const hit = hitAge < .28 ? (input.hitWeight ?? 0) * Math.sin(Math.PI * (hitAge / .28) ** .66) : 0;
      const kick = melee && input.meleeKick ? Math.sin(Math.PI * meleeAge / .34) : 0;
      const guardAge = input.guardAge ?? 10;
      const guard = guardAge < .48 && !castingActive && !input.inFocus
        ? Math.min(1, guardAge * 16) * (1 - THREE.MathUtils.smoothstep(guardAge, .31, .48)) : 0;
      if (this.chestBone && (hit || kick || guard)) {
        this.addBodyOffset(this.chestBone, .22 * hit - .16 * kick + .08 * guard, -.23 * kick, .11 * hit);
      }
      if (guard > 0 && this.upperArmRBone && this.lowerArmRBone) {
        this.addBodyOffset(this.upperArmRBone, -.78 * guard, .12 * guard, -.12 * guard);
        this.addBodyOffset(this.lowerArmRBone, -1.02 * guard, 0, .03 * guard);
      }
    }

    if (input.flight?.active || (input.carryWeight && input.carryWeight !== 'none')) {
      this.focusPoseBlend = this.teleportAimBlend = this.swapAimBlend = this.elementalBlend = 0;
      return;
    }

    // Layer composed procedural upper-body & right-hand casting adjustments on top of rig pose
    this.focusPoseBlend = THREE.MathUtils.lerp(
      this.focusPoseBlend,
      input.inFocus ? 1 : 0,
      1 - Math.exp(-dt * 18)
    );

    const castSnap =
      castingActive
        ? Math.sin(Math.min(1, input.castTriggerAge / 0.28) * Math.PI)
        : 0;
    const activeWeight = Math.max(this.focusPoseBlend, castSnap);

    if (activeWeight > 0.01) {
      const pitchClamp = THREE.MathUtils.clamp(input.aimPitch, -0.55, 0.55);
      if (this.chestBone) {
        this.addBodyOffset(this.chestBone, -pitchClamp * 0.28 * activeWeight, 0, 0);
        this.addBodyOffset(this.chestBone, 0, (0.16 * this.focusPoseBlend - 0.22 * castSnap), 0);
      }
      if (this.headBone) {
        this.addBodyOffset(this.headBone, -pitchClamp * 0.42 * activeWeight, 0, 0);
      }
      if (this.upperArmRBone) {
        // Raise right casting arm smoothly forward toward target instead of hanging at hip
        this.addBodyOffset(this.upperArmRBone, (-0.78 * this.focusPoseBlend - 0.55 * castSnap) - pitchClamp * 0.45 * activeWeight, 0, 0);
        this.addBodyOffset(this.upperArmRBone, 0, 0, -0.18 * this.focusPoseBlend + Math.cos(input.castAngleRad) * 0.25 * castSnap);
      }
      if (this.lowerArmRBone) {
        this.addBodyOffset(this.lowerArmRBone, -0.45 * this.focusPoseBlend + 0.32 * castSnap, 0, 0);
      }
      if (this.wristRBone) {
        this.addBodyOffset(this.wristRBone, 0, 0, 0.18 * this.focusPoseBlend + Math.sin(input.castAngleRad) * 0.38 * castSnap);
      }
    }

    const carrying = (input.carryWeight ?? 'none') !== 'none';
    const teleAimTarget = !!input.teleportAim && !carrying && !input.flight?.active ? 1 : 0;
    this.teleportAimBlend = THREE.MathUtils.lerp(
      this.teleportAimBlend,
      teleAimTarget,
      1 - Math.exp(-dt * 20)
    );
    const teleAge = input.teleportTriggerAge ?? 10;
    const teleSnap = !carrying && teleAge >= 0 && teleAge < 0.16
      ? Math.sin((teleAge / 0.16) * Math.PI)
      : 0;
    const teleWeight = Math.max(this.teleportAimBlend, teleSnap);
    if (teleWeight > 0.01 && activeWeight <= 0.01) {
      const pitchClamp = THREE.MathUtils.clamp(input.aimPitch, -0.5, 0.5);
      if (this.chestBone) {
        this.addBodyOffset(this.chestBone, -pitchClamp * 0.2 * teleWeight, 0, 0);
      }
      if (this.headBone) {
        this.addBodyOffset(this.headBone, -pitchClamp * 0.36 * teleWeight, 0, 0);
      }
      if (this.upperArmRBone) {
        this.addBodyOffset(this.upperArmRBone, (-0.42 * this.teleportAimBlend - 0.32 * teleSnap) - pitchClamp * 0.35 * teleWeight, 0, 0);
        this.addBodyOffset(this.upperArmRBone, 0, 0, -0.1 * this.teleportAimBlend);
      }
      if (this.lowerArmRBone) {
        this.addBodyOffset(this.lowerArmRBone, -0.35 * this.teleportAimBlend + 0.22 * teleSnap, 0, 0);
      }
    }

    const swapAimTarget = !!input.swapAim && !carrying && !input.flight?.active ? 1 : 0;
    this.swapAimBlend = THREE.MathUtils.lerp(
      this.swapAimBlend,
      swapAimTarget,
      1 - Math.exp(-dt * 20)
    );
    const swapAge = input.swapTriggerAge ?? 10;
    const swapClap = !carrying && swapAge >= 0 && swapAge < 0.13
      ? Math.sin((swapAge / 0.13) * Math.PI)
      : 0;
    const swapWeight = Math.max(this.swapAimBlend, swapClap);
    if (swapWeight > 0.01 && activeWeight <= 0.01 && teleWeight <= 0.01) {
      const upperL = this.flightBones.get('upperarml')?.bone;
      const lowerL = this.flightBones.get('lowerarml')?.bone;
      if (this.upperArmRBone) {
        this.addBodyOffset(this.upperArmRBone, -0.45 * this.swapAimBlend - 0.55 * swapClap, 0, 0);
        this.addBodyOffset(this.upperArmRBone, 0, 0, -0.18 * this.swapAimBlend + 0.42 * swapClap);
      }
      if (this.lowerArmRBone) {
        this.addBodyOffset(this.lowerArmRBone, -0.42 * this.swapAimBlend - 0.52 * swapClap, 0, 0);
      }
      if (upperL && swapClap > 0.01) {
        this.addBodyOffset(upperL, -0.55 * swapClap, 0, 0);
        this.addBodyOffset(upperL, 0, 0, -(0.42 * swapClap));
      }
      if (lowerL && swapClap > 0.01) {
        this.addBodyOffset(lowerL, -0.52 * swapClap, 0, 0);
      }
    }

    this.applyElementalPose(dt, input, activeWeight, teleWeight, swapWeight);
  }

  private applyElementalPose(
    dt: number,
    input: CharacterMotionInput,
    activeWeight: number,
    teleWeight: number,
    swapWeight: number
  ): void {
    const ep = input.elementalPose;
    const carrying = (input.carryWeight ?? 'none') !== 'none';
    const burstSnap = ep && ep.age >= 0 && ep.age < 0.28 ? Math.sin((ep.age / 0.28) * Math.PI) : 0;
    const targetBlend = !carrying && !input.flight?.active && ep
      ? Math.max(ep.holdBlend, burstSnap)
      : 0;

    this.elementalBlend = THREE.MathUtils.lerp(this.elementalBlend, targetBlend, 1 - Math.exp(-dt * 18));
    if (this.elementalBlend < 0.01 || activeWeight > 0.01 || teleWeight > 0.01 || swapWeight > 0.01 || !ep) {
      return;
    }

    const w = this.elementalBlend;
    const pitchClamp = THREE.MathUtils.clamp(input.aimPitch, -0.55, 0.55);
    const upperL = this.flightBones.get('upperarml')?.bone;
    const lowerL = this.flightBones.get('lowerarml')?.bone;
    const twoHands = ep.twoHanded || ep.action === 'group' || ep.action === 'wave' || ep.action === 'boulder' || ep.action === 'wall' || ep.action === 'pillar' || ep.action === 'shield' || ep.action === 'open' || ep.action === 'grow' || ep.action === 'pulse' || ep.action === 'blast' || ep.action === 'stop' || ep.action === 'repair';

    if (this.chestBone) {
      this.addBodyOffset(this.chestBone, (-pitchClamp * 0.24 + (ep.action === 'arc' ? -0.08 : ep.action === 'pillar' || ep.action === 'strike' ? -0.14 : ep.action === 'pulse' || ep.action === 'blast' ? 0.08 : 0)) * w, 0, 0);
      if (ep.action === 'arc' || ep.action === 'whip') {
        const sweep = Math.sin(Math.min(1, ep.age / 0.25) * Math.PI * 2 - Math.PI * 0.5);
        this.addBodyOffset(this.chestBone, 0, sweep * 0.42 * w, 0);
      } else if (ep.action === 'jab' || ep.action === 'shot' || ep.action === 'snap' || ep.action === 'detonate') {
        this.addBodyOffset(this.chestBone, 0, -(0.26 * burstSnap), 0);
      }
    }
    if (this.headBone) {
      this.addBodyOffset(this.headBone, -pitchClamp * 0.38 * w, 0, 0);
    }

    if (this.upperArmRBone) {
      const jabDrive = ep.action === 'jab' || ep.action === 'shot' || ep.action === 'snap' || ep.action === 'detonate' ? -1.08 * burstSnap : 0;
      const liftDrive = ep.action === 'pillar' || ep.action === 'boulder' || ep.action === 'wall' || ep.action === 'grow' || ep.action === 'strike' ? -0.96 * w : 0;
      const streamDrive = ep.action === 'stream' || ep.action === 'jet' || ep.action === 'hold' || ep.action === 'field' || ep.action === 'draw' || ep.action === 'aim' || ep.action === 'open' || ep.action === 'shrink' || ep.action === 'rewind' || ep.action === 'repair' ? -0.84 * w : 0;
      const sweepDrive = ep.action === 'arc' || ep.action === 'gust' || ep.action === 'whip' || ep.action === 'pulse' || ep.action === 'blast' || ep.action === 'stop' ? -0.68 * w : 0;
      this.addBodyOffset(this.upperArmRBone, (jabDrive + liftDrive + streamDrive + sweepDrive) - pitchClamp * 0.44 * w, 0, 0);

      if (ep.action === 'arc' || ep.action === 'whip' || ep.action === 'vortex') {
        const t = Math.min(1, ep.age / 0.26);
        this.addBodyOffset(this.upperArmRBone, 0, 0, (-0.48 + t * 0.92) * w);
      } else if (ep.action === 'draw' || ep.action === 'shield' || ep.action === 'pulse' || ep.action === 'blast' || ep.action === 'stop') {
        this.addBodyOffset(this.upperArmRBone, 0, 0, -0.32 * w);
      } else {
        this.addBodyOffset(this.upperArmRBone, 0, 0, -0.16 * w);
      }
    }
    if (this.lowerArmRBone) {
      const extend = ep.action === 'jab' || ep.action === 'shot' || ep.action === 'jet' || ep.action === 'snap' || ep.action === 'detonate' || ep.action === 'strike' ? 0.28 : -0.42;
      this.addBodyOffset(this.lowerArmRBone, extend * w, 0, 0);
    }

    if (upperL) {
      if (twoHands) {
        this.addBodyOffset(upperL, (-0.76 * w) - pitchClamp * 0.36 * w, 0, 0);
        this.addBodyOffset(upperL, 0, 0, 0.24 * w);
      } else {
        // Subtle martial balance guard on off-hand during one-handed casts
        this.addBodyOffset(upperL, -0.22 * w, 0, 0.14 * w);
      }
    }
    if (lowerL) {
      this.addBodyOffset(lowerL, (twoHands ? -0.46 : -0.32) * w, 0, 0);
    }
  }

  public resetSpeedPose(): void {
    this.speedBlend = 0;
    this.carryBlend = this.carrySupportBlend = 0;
    if (this.flightBlend === 0) {
      this.flightPivot.rotation.set(0, 0, 0);
      this.flightPivot.position.y = 0.8;
    }
  }

  private applySpeedAndCarryPose(dt: number, input: CharacterMotionInput): void {
    if (input.flight?.active) {
      this.speedBlend = 0;
      this.carryBlend = this.carrySupportBlend = 0;
      return;
    }

    const ss = input.superSpeed;
    const speedActive = !!ss && (ss.horizSpeed > 6.5 || ss.wallActive || ss.waterActive || (ss.intent === 'brake' && ss.horizSpeed > 4));
    this.speedBlend = THREE.MathUtils.damp(this.speedBlend, speedActive ? 1 : 0, speedActive ? 11 : 14, dt);
    if (this.speedBlend < 0.001 && !speedActive) this.speedBlend = 0;

    const carryWeight = input.carryWeight ?? 'none';
    const carrying = carryWeight !== 'none';
    this.carryBlend = THREE.MathUtils.damp(this.carryBlend, carrying ? 1 : 0, carrying ? 16 : 14, dt);
    if (this.carryBlend < 0.001 && !carrying) this.carryBlend = 0;
    const twoHands = carryWeight === 'medium' || carryWeight === 'heavy';
    this.carrySupportBlend = THREE.MathUtils.damp(this.carrySupportBlend, twoHands ? 1 : 0, 15, dt);

    if (this.flightBlend === 0) {
      if (ss && this.speedBlend > 0.001) {
        const sprintNorm = THREE.MathUtils.smoothstep(ss.horizSpeed, 7, 55);
        const braking = ss.intent === 'brake' && ss.horizSpeed > 5.5;
        let targetPitch = 0;
        let targetRoll = 0;
        let targetOffsetY = 0;

        if (ss.wallActive) {
          if (ss.wallMode === 'horizontal') {
            targetPitch = 0.14;
            targetRoll = -ss.wallSide * 0.44;
          } else {
            targetPitch = 0.48;
            targetRoll = 0;
          }
        } else if (braking) {
          targetPitch = -0.18;
          targetOffsetY = -0.16;
        } else {
          targetPitch = 0.08 + sprintNorm * 0.28;
          targetOffsetY = -0.05 * sprintNorm;
          const heading = this.root.rotation.y;
          const sideAccel = ss.acceleration.x * Math.cos(heading) - ss.acceleration.z * Math.sin(heading);
          targetRoll = THREE.MathUtils.clamp(-sideAccel / 155, -0.32, 0.32) * (0.35 + sprintNorm * 0.65);
        }

        this.flightPivot.rotation.x = THREE.MathUtils.damp(this.flightPivot.rotation.x, targetPitch * this.speedBlend, 11, dt);
        this.flightPivot.rotation.z = THREE.MathUtils.damp(this.flightPivot.rotation.z, targetRoll * this.speedBlend, 10, dt);
        this.flightPivot.position.y = THREE.MathUtils.damp(this.flightPivot.position.y, 0.8 + targetOffsetY * this.speedBlend, 12, dt);

        const chest = this.flightBones.get('chest');
        if (chest) {
          this.boneOffset.setFromEuler(this.poseEuler.set(0.10 * sprintNorm * this.speedBlend, 0, targetRoll * 0.16 * this.speedBlend));
          chest.bone.quaternion.multiply(this.boneOffset);
        }
        const head = this.flightBones.get('head');
        if (head) {
          this.boneOffset.setFromEuler(this.poseEuler.set(-this.flightPivot.rotation.x * 0.58, 0, -this.flightPivot.rotation.z * 0.52));
          head.bone.quaternion.multiply(this.boneOffset);
        }
        if (!carrying && input.grounded && this.currentState === 'sprint' && this.currentAction) {
          const cycle = this.currentAction.time / this.currentAction.getClip().duration * Math.PI * 2;
          const swing = Math.sin(cycle) * (.37 + sprintNorm * .23);
          const weight = this.speedBlend * .46;
          this.aimLimb('upperarml', .14, -1, swing, weight);
          this.aimLimb('upperarmr', -.14, -1, -swing, weight);
          this.aimLimb('lowerarml', .13, -.62, .8 + swing * .55, weight);
          this.aimLimb('lowerarmr', -.13, -.62, .8 - swing * .55, weight);
        }
      } else {
        this.flightPivot.rotation.x = THREE.MathUtils.damp(this.flightPivot.rotation.x, 0, 14, dt);
        this.flightPivot.rotation.z = THREE.MathUtils.damp(this.flightPivot.rotation.z, 0, 14, dt);
        this.flightPivot.position.y = THREE.MathUtils.damp(this.flightPivot.position.y, 0.8, 14, dt);
      }
    }

    const pitchBias = THREE.MathUtils.clamp(input.aimPitch, -0.45, 0.45) * 0.35;
    for (const side of ['l', 'r']) {
      const blend = side === 'l' ? this.carrySupportBlend : this.carryBlend;
      if (blend <= .001) continue;
      const sign = side === 'l' ? 1 : -1;
      const upper = this.flightBones.get(`upperarm${side}`);
      const lower = this.flightBones.get(`lowerarm${side}`);
      if (upper) {
        this.limbDirection.set(sign * .16, -.48 - pitchBias, .76);
        this.aimBone(upper, blend * .95);
      }
      if (lower) {
        this.limbDirection.set(sign * -.07, .20 - pitchBias, .97);
        this.aimBone(lower, blend * .95);
      }
    }
  }

  private applySpectralPose(dt: number, input: CharacterMotionInput): void {
    this.spectralBlend = THREE.MathUtils.damp(this.spectralBlend, input.spectralDrift ? 1 : 0, 12, dt);
    const weight = this.spectralBlend;
    if (weight < .005 || input.flight?.active) return;
    if (!input.spectralReducedMotion) this.spectralClock += dt;
    const drift = input.spectralReducedMotion ? 0 : Math.sin(this.spectralClock * 2.05);
    const vertical = THREE.MathUtils.clamp(input.verticalVel / 14, -1, 1);
    this.flightPivot.position.y += drift * .028 * weight;
    this.flightPivot.rotation.x += THREE.MathUtils.clamp(input.horizSpeed * .014 - vertical * .11, -.12, .23) * weight;
    this.flightPivot.rotation.z += drift * .018 * weight;
    for (const [side, sign] of [['l', 1], ['r', -1]] as const) {
      this.aimLimb(`upperleg${side}`, sign * .11, -1, -vertical * .18 + sign * .1, weight * .72);
      this.aimLimb(`lowerleg${side}`, sign * .07, -1, -.16 - Math.max(0, vertical) * .16, weight * .74);
      if ((input.carryWeight ?? 'none') === 'none') {
        this.aimLimb(`upperarm${side}`, sign * (.29 + Math.abs(vertical) * .12), -1, -.12, weight * .86);
        this.aimLimb(`lowerarm${side}`, sign * .37, -1, .14 + drift * .06, weight * .85);
      }
    }
  }

  public resetFlightPose(): void {
    if (this.flightBlend > 0) {
      for (const { bone, animated } of this.flightBones.values()) bone.quaternion.copy(animated);
    }
    for (const link of this.feet) link.foot.position.copy(link.animatedPosition);
    this.flightBlend = 0;
    this.flightClock = 0;
    this.wasGrounded = true;
    this.landTimer = 0;
    this.airborneTime = 0;
    this.peakAirFallSpeed = 0;
    this.flightPivot.rotation.set(0, 0, 0);
    this.flightPivot.position.y = 0.8;
  }

  private pinFeetToAnkles(): void {
    // Foot.L/R are independent IK siblings of Body under Root; keep them locked to LowerLeg ankles across crossfades and scale changes.
    for (const { foot, shin, ankleInShin } of this.feet) {
      if (!foot.parent) continue;
      shin.localToWorld(this.anklePosition.copy(ankleInShin));
      foot.parent.worldToLocal(this.anklePosition);
      foot.position.copy(this.anklePosition);
    }
  }

  private applyFlightPose(dt: number, flight?: FlightMotion): void {
    const active = flight?.active === true;
    this.flightBlend = THREE.MathUtils.damp(this.flightBlend, active ? 1 : 0, active ? 12 : 15, dt);
    if (this.flightBlend < 0.001 && !active) this.flightBlend = 0;
    // On the ground, keep the previous pivot so speed and carry can damp toward their targets.
    if (!flight || this.flightBlend === 0) return;

    this.flightClock += dt;
    const brake = flight.phase === 'brake';
    const brace = flight.impactBrace * this.flightBlend;
    const speed = Math.hypot(flight.velocity.x, flight.velocity.z);
    const stream = THREE.MathUtils.smoothstep(speed, 2, CONFIG.flight.boostSpeed * 0.8);
    const climb = Math.atan2(flight.velocity.y, Math.max(6, speed));
    const lean = active && !brake
      ? THREE.MathUtils.clamp(Math.min(0.33, speed * 0.031) + 0.98 * stream - climb * (0.12 + stream * 0.32), -0.15, 1.48)
      : active && brake ? -0.12 : 0;
    const heading = this.root.rotation.y;
    const sideAccel = flight.acceleration.x * Math.cos(heading) - flight.acceleration.z * Math.sin(heading);
    const bank = active && !brake ? -THREE.MathUtils.clamp(sideAccel / 195, -0.37, 0.37) * (0.45 + stream * 0.55) : 0;
    this.flightPivot.rotation.x = THREE.MathUtils.damp(this.flightPivot.rotation.x, lean - brace * 0.14, 9, dt);
    this.flightPivot.rotation.z = THREE.MathUtils.damp(this.flightPivot.rotation.z, bank, 8, dt);
    const drift = Math.sin(this.flightClock * 3.1);
    this.flightPivot.position.y = 0.8 + drift * 0.026 * (1 - stream) * this.flightBlend - brace * 0.045;

    for (const side of ['l', 'r']) {
      const sign = side === 'l' ? 1 : -1;
      const asymmetry = sign * (0.08 + drift * 0.045 * (1 - stream));
      this.aimLimb(`upperarm${side}`, sign * (brake ? .50 : .23 + .15 * stream), -1,
        (brake ? .43 : -.06 - .42 * stream) + asymmetry + brace * .34);
      this.aimLimb(`lowerarm${side}`, sign * (brake ? .30 : .15), -1,
        brake ? 1.05 : -.04 - .45 * stream);
      this.aimLimb(`upperleg${side}`, sign * .13, -1, (brake ? .46 : .03 - stream * .07) + asymmetry);
      this.aimLimb(`lowerleg${side}`, sign * .08, -1, brake ? -.49 : -.17 + stream * .09 - asymmetry);
      this.offsetBone(`foot${side}`, -.15 * stream, 0, 0);
    }
    for (const { foot, shin, ankleInShin } of this.feet) {
      shin.localToWorld(this.anklePosition.copy(ankleInShin));
      foot.parent!.worldToLocal(this.anklePosition);
      foot.position.lerp(this.anklePosition, this.flightBlend);
    }
    this.offsetBone('chest', -0.10 * stream, bank * 0.27, 0);
    this.offsetBone('head', -this.flightPivot.rotation.x * 0.63, -bank * 0.36, -bank * 0.42);
  }

  private aimLimb(name: string, x: number, y: number, z: number, weight = this.flightBlend): void {
    const joint = this.flightBones.get(name);
    if (!joint) return;
    this.limbDirection.set(x, y, z).normalize();
    this.aimBone(joint, weight);
  }

  private aimBone(joint: { bone: THREE.Object3D; rest: THREE.Quaternion; axis: THREE.Vector3 }, weight: number): void {
    if (!joint.bone.parent) return;
    this.flightPivot.getWorldQuaternion(this.poseOrientation);
    joint.bone.parent.getWorldQuaternion(this.parentOrientation).invert();
    this.limbDirection.applyQuaternion(this.poseOrientation).applyQuaternion(this.parentOrientation).normalize();
    this.restDirection.copy(joint.axis).applyQuaternion(joint.rest).normalize();
    this.boneTarget.setFromUnitVectors(this.restDirection, this.limbDirection).multiply(joint.rest);
    joint.bone.quaternion.slerp(this.boneTarget, weight);
  }

  private addBodyOffset(bone: THREE.Object3D, pitch: number, yaw: number, roll: number): void {
    if (!bone.parent) return;
    this.flightPivot.getWorldQuaternion(this.poseOrientation);
    bone.parent.getWorldQuaternion(this.parentOrientation).invert().multiply(this.poseOrientation);
    this.boneOffset.setFromEuler(this.poseEuler.set(pitch * .74, yaw * .74, roll * .74, 'YXZ'));
    this.boneTarget.copy(this.parentOrientation).multiply(this.boneOffset).multiply(this.parentOrientation.invert());
    bone.quaternion.premultiply(this.boneTarget).normalize();
  }

  private offsetBone(name: string, pitch: number, yaw: number, roll: number): void {
    const joint = this.flightBones.get(name);
    if (!joint) return;
    this.boneOffset.setFromEuler(this.poseEuler.set(pitch, yaw, roll));
    this.boneTarget.copy(joint.rest).multiply(this.boneOffset);
    joint.bone.quaternion.slerp(this.boneTarget, this.flightBlend);
  }
}
