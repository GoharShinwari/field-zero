import assert from 'node:assert/strict';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { createServer } from 'vite';

// Physics uses the same meshes as gameplay. This shim supplies their unused texture drawing calls.
const context = new Proxy({}, { get: (state, key) => state[key] ?? (() => {}) });
globalThis.document = { createElement: () => ({ getContext: () => context }) };

const server = await createServer({ server: { middlewareMode: true, ws: false }, optimizeDeps: { noDiscovery: true }, appType: 'custom' });
try {
  const { ABILITY_CATALOG, CONFIG, DEFAULT_SETTINGS } = await server.ssrLoadModule('/src/config.ts');
  const { CastingSystem } = await server.ssrLoadModule('/src/casting.ts');
  const { LimitlessController } = await server.ssrLoadModule('/src/limitless.ts');
  const { PhysicsRegistry } = await server.ssrLoadModule('/src/physics.ts');
  const { findPoseObstruction } = await server.ssrLoadModule('/src/restorationGeometry.ts');
  const { createBoxPoly } = await server.ssrLoadModule('/src/slicer.ts');
  const { assemblyFromConvexPoly } = await server.ssrLoadModule('/src/meshSlicer.ts');
  const availableAbilities = ABILITY_CATALOG.filter((entry) => entry.available).map((entry) => entry.id);
  assert.equal(availableAbilities.length, 19, 'all nineteen standalone abilities remain available');
  assert.ok(availableAbilities.includes('clones'), 'Shadow Clones remains playable');

  async function withWorld(test) {
    const physics = new PhysicsRegistry(new THREE.Scene());
    await physics.init();
    const ground = physics.addStaticBox(0, 1.65, 0, 50, .55, 50);
    physics.tagTerrain(ground);
    await test(physics);
    physics.clearAllSliceables();
    physics.world.free();
  }

  function box(physics, dimensions, position, fixed, support) {
    const entity = physics.spawnSliceable(createBoxPoly(...dimensions, 0), 'concrete',
      new THREE.Vector3(...position), new THREE.Quaternion(), undefined, undefined, false, fixed, support);
    assert.ok(entity, 'expected a registered convex target');
    return entity;
  }

  function castPurple(physics, charge = .3) {
    const eye = new THREE.Vector3(0, 3.75, 10);
    const player = {
      getEyePosition: () => eye.clone(),
      getCameraOriginAndDir: (position, direction) => {
        position.copy(eye).add(new THREE.Vector3(.5, 0, 3.5));
        direction.set(0, 0, -1);
      },
      getCollider: () => undefined,
      getBody: () => undefined,
    };
    const cues = [];
    const power = new LimitlessController(physics, player, { editTerrain: () => ({ ok: false }) }, {},
      () => DEFAULT_SETTINGS.limitless, (cue) => cues.push(cue));
    physics.refreshSceneQueries();
    power.choose('purple');
    power.press(false);
    power.update(charge);
    power.release();
    for (let frame = 0; frame < 85; frame++) {
      physics.stepRealTime(1 / 60, (dt) => {
        power.step(dt);
        return 1;
      });
    }
    return { cues, feedback: power.feedback };
  }

  await withWorld((physics) => {
    const wall = box(physics, [4.7, 1.1, .5], [.5, 3.52, 2], true);
    const loose = box(physics, [.82, 1.1, .54], [.5, 3.52, -3], false);
    const { cues } = castPurple(physics);
    assert.ok(cues.includes('carve'));
    assert.ok(!physics.entities.has(wall.id), 'Purple replaces the cut wall with convex fragments');
    assert.ok(!physics.entities.has(loose.id), 'the same shot reaches the loose target behind the wall');
    assert.ok(physics.getActiveFragmentCount() > 0, 'solid wall edges survive the bore');
  });

  await withWorld((physics) => {
    const slab = physics.spawnVisualSliceable(
      assemblyFromConvexPoly(createBoxPoly(17.2, .28, 18, 0)), 'concrete',
      new THREE.Vector3(.5, 2.34, 2.1), new THREE.Quaternion(),
      undefined, undefined, false, true, undefined, [RAPIER.ColliderDesc.cuboid(8.6, .14, 9)]
    );
    const wall = box(physics, [3.1, 5.8, .25], [.5, 5.1, -5.8], true);
    const { cues, feedback } = castPurple(physics, .64);
    assert.ok(cues.includes('carve'), 'shallow floor sweep should carve: ' + feedback);
    assert.ok(!physics.entities.has(slab.id), 'Purple still carves the floor it grazes');
    assert.ok(!physics.entities.has(wall.id), 'grazing the floor does not exhaust the bore before the wall');
    assert.ok(physics.getActiveFragmentCount() < 26,
      `one pass leaves a bounded set of floor and wall pieces (got ${physics.getActiveFragmentCount()})`);
  });

  await withWorld((physics) => {
    physics.addStaticBox(.5, 3.65, 4, 3, 1.45, .45);
    const target = box(physics, [.8, 1.1, .5], [.5, 3.52, 1], true);
    const { cues } = castPurple(physics, 1.5);
    assert.ok(cues.includes('blocked'));
    assert.ok(physics.entities.has(target.id), 'uncarvable geometry protects targets behind it');
  });

  await withWorld((physics) => {
    const eye = new THREE.Vector3(0, 7.75, 10);
    const player = {
      getEyePosition: () => eye.clone(),
      getCameraOriginAndDir: (origin, direction) => { origin.copy(eye); direction.set(0, 0, -1); },
      getBody: () => undefined, getCollider: () => undefined, hasKey: () => false,
    };
    const shoot = (technique, output) => {
      const spent = [];
      const ability = new LimitlessController(physics, player, { editTerrain: () => ({ ok: false }) },
        { applySpatialFlow() {} }, () => DEFAULT_SETTINGS.limitless, () => {});
      ability.power = (units) => { spent.push(units); return 1; };
      ability.choose(technique);
      ability.adjustOutput((output - 100) / 5);
      ability.press(false);
      ability.update(2);
      assert.equal(ability.charge(), 1);
      assert.equal(ability.outputPercent, output);
      const anchor = ability.preview.origin.clone();
      const range = ability.previewSize(technique, 1).range;
      ability.release();
      ability.step(1e-6);
      const launched = technique === 'blue' ? ability.blue?.position :
        technique === 'red' ? ability.red?.position : ability.events.find(e => e.style === 'pulse')?.position;
      assert.ok(launched && launched.distanceTo(anchor) < .001, technique + ' charge and launch share one origin');
      assert.ok(launched.distanceTo(eye) > .8, technique + ' forms in front of the caster');
      return { range, size: ability.blue?.radius ?? ability.red?.radius ?? ability.purple?.radius, spent: spent[0] };
    };
    for (const technique of ['blue', 'red', 'purple']) {
      const half = shoot(technique, 50);
      const max = shoot(technique, 100);
      assert.ok(half.range < max.range && half.size < max.size && half.spent < max.spent,
        technique + ' full charge respects selected radius, range and resource output');
    }
  });

  await withWorld((physics) => {
    const eye = new THREE.Vector3(0, 7.75, 10);
    const player = {
      getEyePosition: () => eye.clone(),
      getCameraOriginAndDir: (origin, direction) => { origin.copy(eye); direction.set(0, 0, -1); },
      getBody: () => undefined, getCollider: () => undefined,
    };
    const fieldCenters = [];
    const water = { applySpatialFlow: (center) => fieldCenters.push(center.clone()) };
    const ability = new LimitlessController(physics, player, {}, water, () => DEFAULT_SETTINGS.limitless, () => {});
    box(physics, [4, 5, .24], [0, 7.55, 1.5], true);
    physics.refreshSceneQueries();
    ability.press(false);
    ability.update(2);
    const origin = ability.preview.origin.clone();
    ability.release();
    ability.step(1 / 60);
    assert.ok(ability.blue.position.distanceTo(origin) < 1, 'Blue starts near its charging sphere');
    assert.equal(ability.field, undefined, 'no pull field exists while Blue is in flight');
    assert.equal(fieldCenters.length, 0);
    for (let frame = 0; frame < 16 && !ability.field; frame++) ability.step(1 / 60);
    assert.ok(ability.field && !ability.blue, 'impact turns Blue into a pull field');
    assert.ok(ability.field.center.z > 1.62 && ability.field.center.z < 2.2, 'Blue stops on the near side of the wall');
    ability.step(1 / 60);
    assert.ok(fieldCenters.at(-1).equals(ability.field.center), 'pull starts at the impact position');
    ability.cancel();
    assert.equal(ability.field, undefined);
  });

  {
    const jobs = [];
    const silent = new Proxy({}, { get: () => () => {} });
    const camera = new THREE.PerspectiveCamera();
    const casting = new CastingSystem(camera, { queueTravelingSlash: (job) => jobs.push(job), setTimeScale() {} },
      { getEyePosition: () => new THREE.Vector3(), triggerCastAnimation() {}, setControlsEnabled() {}, setFocusAim() {} },
      silent, silent);
    casting.onMouseDown(2);
    assert.equal(casting.slashForm, 'Cleave');
    casting.onMouseDown(2);
    assert.equal(casting.slashForm, 'Slash Barrage');
    assert.equal(jobs.length, 0, 'selection alone queues no cuts');
    casting.onKeyDownQ(100, false);
    casting.onKeyUpQ(110);
    assert.equal(jobs.length, 4, 'tapping Q fires the four selected barrage cuts');
    assert.ok(jobs.every((job) => job.source.technique === 'Slash Barrage'));
    casting.onKeyDownQ(10_000, false);
    casting.update(10_000 + CONFIG.casting.holdThresholdMs, 0);
    assert.equal(casting.state, 'FOCUS');
    casting.onMouseDown(0);
    assert.ok(casting.drag.active);
    casting.onMouseDown(2);
    assert.ok(!casting.drag.active && casting.slashForm === 'Slash Barrage', 'right-click in Focus undoes without changing form');
    casting.onKeyUpQ(10_600);
    assert.equal(jobs.length, 4, 'holding Q does not also fire the selected form');
  }

  await withWorld((physics) => {
    physics.registerSupportNode('load-bearing-pier', true);
    physics.registerSupportNode('dependent-deck', false, [['load-bearing-pier']]);
    const pier = box(physics, [.7, 2, .75], [.5, 3.2, 2], true, 'load-bearing-pier');
    const deck = box(physics, [2.7, .4, 2.8], [.5, 4.4, 2], true, 'dependent-deck');
    const result = physics.detachEntityToDynamic(pier);
    assert.ok(result.collapsePositions.length);
    const [fallenDeck] = physics.lineage.collectLiveDescendants(deck.id);
    assert.ok(physics.entities.get(fallenDeck)?.body.isDynamic(), 'loss of the pier releases the dependent deck to Rapier');

    const restorePosition = new THREE.Vector3(8, 3, 0);
    const desc = RAPIER.ColliderDesc.cuboid(.5, .5, .5);
    const skin = new THREE.Quaternion();
    const blocker = box(physics, [1, 1, 1], [8, 3, 0], true);
    physics.refreshSceneQueries();
    assert.equal(physics.getEntityByCollider(findPoseObstruction(physics, [desc], restorePosition, skin, new Set())), blocker);
    assert.equal(findPoseObstruction(physics, [desc], restorePosition, skin, new Set([blocker.id])), undefined);
  });

  console.log('Passed district physics checks for the 19-mode roster, Purple, structural collapse and reconstruction clearance.');
} catch (error) {
  console.error(error.stack ?? error);
  process.exitCode = 1;
} finally {
  await server.close();
}
