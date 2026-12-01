import * as THREE from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';

const jointTargets: Record<string, string> = {
  pelvis: 'Hips', spine_01: 'Abdomen', spine_02: 'Torso', spine_03: 'Chest', neck_01: 'Neck', Head: 'Head',
  clavicle_l: 'ShoulderL', clavicle_r: 'ShoulderR', upperarm_l: 'UpperArmL', upperarm_r: 'UpperArmR',
  lowerarm_l: 'LowerArmL', lowerarm_r: 'LowerArmR', hand_l: 'WristL', hand_r: 'WristR',
  thigh_l: 'UpperLegL', thigh_r: 'UpperLegR', calf_l: 'LowerLegL', calf_r: 'LowerLegR',
};

export interface FootLink {
  foot: THREE.Object3D;
  shin: THREE.Object3D;
  ankleInShin: THREE.Vector3;
}

export function findFootLinks(character: THREE.Object3D): FootLink[] {
  character.updateWorldMatrix(true, true);
  const links: FootLink[] = [];
  for (const side of ['L', 'R']) {
    const foot = character.getObjectByName('Foot' + side);
    const shin = character.getObjectByName('LowerLeg' + side);
    if (!foot || !shin || !foot.parent || foot.parent === shin) continue;
    links.push({ foot, shin, ankleInShin: shin.worldToLocal(foot.getWorldPosition(new THREE.Vector3())) });
  }
  return links;
}

export function retargetMotion(library: GLTF, character: THREE.Group): THREE.AnimationClip[] {
  library.scene.updateMatrixWorld(true);
  character.updateMatrixWorld(true);
  const links = findFootLinks(character);
  const joints = new Map<string, { target: THREE.Object3D; restInverse: THREE.Quaternion; basis: THREE.Quaternion; inverse: THREE.Quaternion }>();
  for (const [name, targetName] of Object.entries(jointTargets)) {
    const source = library.scene.getObjectByName(name);
    const target = character.getObjectByName(targetName);
    if (!source || !target) continue;
    const basis = target.getWorldQuaternion(new THREE.Quaternion()).invert()
      .multiply(source.getWorldQuaternion(new THREE.Quaternion()));
    joints.set(name, { target, restInverse: source.quaternion.clone().invert(), basis, inverse: basis.clone().invert() });
  }
  const pelvis = library.scene.getObjectByName('pelvis');
  const body = character.getObjectByName('Body');
  const pelvisRest = pelvis?.getWorldPosition(new THREE.Vector3());
  const bodyRest = body?.position.clone();
  const floor = Math.min(...links.map(({ foot }) => foot.getWorldPosition(new THREE.Vector3()).y));
  const sourceFeet = links.flatMap((link) => {
    const foot = library.scene.getObjectByName('foot_' + link.foot.name.at(-1)?.toLowerCase());
    if (!foot) return [];
    const basis = foot.getWorldQuaternion(new THREE.Quaternion()).invert()
      .multiply(link.foot.getWorldQuaternion(new THREE.Quaternion()));
    return [{ ...link, source: foot, basis }];
  });
  const sourceMixer = new THREE.AnimationMixer(library.scene);
  const targetMixer = new THREE.AnimationMixer(character);
  const delta = new THREE.Quaternion();
  const deltaPosition = new THREE.Vector3();
  const sourceFloor = Math.min(...sourceFeet.map(({ source }) => source.getWorldPosition(new THREE.Vector3()).y));
  const orientation = new THREE.Quaternion();
  const worldPoint = new THREE.Vector3();
  return library.animations.map((clip) => {
    const tracks: THREE.KeyframeTrack[] = clip.tracks.flatMap((track) => {
      const binding = THREE.PropertyBinding.parseTrackName(track.name);
      const joint = joints.get(binding.nodeName);
      if (!joint || binding.propertyName !== 'quaternion') return [];
      const values = new Float32Array(track.values.length);
      const jump = clip.name === 'Jump_Start' || clip.name === 'Jump_Loop';
      const torso = /^(pelvis|spine_)/.test(binding.nodeName);
      const weight = jump && binding.nodeName.startsWith('thigh_') ? .67
        : jump && binding.nodeName.startsWith('upperarm_') ? .82
        : clip.name === 'Spell_Simple_Shoot' && torso ? .65 : 1;
      for (let i = 0; i < values.length; i += 4) {
        delta.fromArray(track.values, i).premultiply(joint.restInverse);
        if (weight < 1) delta.slerp(identity, 1 - weight);
        delta.premultiply(joint.basis).multiply(joint.inverse)
          .premultiply(joint.target.quaternion).normalize().toArray(values, i);
      }
      return [new THREE.QuaternionKeyframeTrack(joint.target.name + '.quaternion', track.times, values)];
    });
    const retargeted = new THREE.AnimationClip(clip.name, clip.duration, tracks);
    if (!pelvis || !pelvisRest || !body?.parent || !bodyRest || !sourceFeet.length) return retargeted;
    const sourceAction = sourceMixer.clipAction(clip).setLoop(THREE.LoopOnce, 1);
    const targetAction = targetMixer.clipAction(retargeted).setLoop(THREE.LoopOnce, 1);
    sourceAction.clampWhenFinished = targetAction.clampWhenFinished = true;
    sourceAction.play();
    targetAction.play();

    // The main capsule already launches the player. Start the jump clip after its anticipation crouch.
    const start = clip.name === 'Jump_Start' ? 0.105 : 0;
    const locomotion = clip.name === 'Sprint_Loop' || clip.name === 'Walk_Carry_Loop';
    const count = Math.ceil((clip.duration - start) * 30);
    const times = Float32Array.from({ length: count + 1 }, (_, index) => (clip.duration - start) * index / count);
    const hips = new Float32Array(times.length * 3);
    const feet = sourceFeet.map(() => ({ positions: new Float32Array(times.length * 3), rotations: new Float32Array(times.length * 4) }));
    const rotations = tracks.map(() => new Float32Array(times.length * 4));
    const slots = tracks.map((track) => character.getObjectByName(THREE.PropertyBinding.parseTrackName(track.name).nodeName)!);

    times.forEach((time, i) => {
      sourceMixer.setTime(start + time);
      targetMixer.setTime(start + time);
      pelvis.getWorldPosition(worldPoint).sub(pelvisRest);
      // The source rig supplies the vertical weight shift. Planar travel belongs to game physics.
      const weightShift = clip.name === 'Jump_Land' ? .72 : .88;
      body.position.copy(bodyRest);
      body.getWorldPosition(deltaPosition).addScaledVector(upAxis, worldPoint.y * weightShift);
      body.parent!.worldToLocal(deltaPosition);
      body.position.copy(deltaPosition);
      let lowest = Infinity;
      for (const link of sourceFeet) {
        lowest = Math.min(lowest, link.shin.localToWorld(worldPoint.copy(link.ankleInShin)).y);
      }
      // Match the source footfalls while keeping the shorter Modular Males rig off the floor.
      const sourceAnkle = Math.min(...sourceFeet.map(({ source }) => source.getWorldPosition(worldPoint).y));
      const stanceHeight = floor + THREE.MathUtils.clamp(sourceAnkle - sourceFloor, 0, .13);
      const correction = locomotion ? stanceHeight - lowest : Math.max(0, floor - .018 - lowest);
      body.getWorldPosition(deltaPosition);
      deltaPosition.y += correction;
      body.position.copy(body.parent!.worldToLocal(deltaPosition));
      body.position.toArray(hips, i * 3);
      slots.forEach((joint, index) => joint.quaternion.toArray(rotations[index], i * 4));
      sourceFeet.forEach((link, index) => {
        const parent = link.foot.parent!;
        link.shin.localToWorld(worldPoint.copy(link.ankleInShin));
        parent.worldToLocal(worldPoint).toArray(feet[index].positions, i * 3);
        link.source.getWorldQuaternion(orientation).multiply(link.basis);
        delta.copy(parent.getWorldQuaternion(delta).invert()).multiply(orientation).normalize();
        delta.toArray(feet[index].rotations, i * 4);
      });
    });
    sourceAction.stop();
    targetAction.stop();
    targetMixer.uncacheClip(retargeted);
    body.position.copy(bodyRest);
    return new THREE.AnimationClip(clip.name, clip.duration - start, [
      ...tracks.map((track, i) => new THREE.QuaternionKeyframeTrack(track.name, times, rotations[i])),
      new THREE.VectorKeyframeTrack(body.name + '.position', times, hips),
      ...feet.flatMap((data, i) => [
        new THREE.VectorKeyframeTrack(sourceFeet[i].foot.name + '.position', times, data.positions),
        new THREE.QuaternionKeyframeTrack(sourceFeet[i].foot.name + '.quaternion', times, data.rotations),
      ]),
    ]);
  });
}

const identity = new THREE.Quaternion();
const upAxis = new THREE.Vector3(0, 1, 0);
