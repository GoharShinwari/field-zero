import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { createServer } from 'vite';

// Skip GPU textures while loading the shipped meshes, skin weights and animation tracks.
const canvasContext = new Proxy({}, { get: (state, key) => state[key] ?? (() => {}) });
globalThis.document = { createElement: () => ({ getContext: () => canvasContext }) };
globalThis.ProgressEvent ??= class ProgressEvent extends Event {};
const loader = new GLTFLoader();
const assetRoot = new URL('../public/assets/field-zero/', import.meta.url);

async function loadModel(path) {
  const url = new URL(path, assetRoot);
  const bytes = await readFile(url);
  const isGlb = path.endsWith('.glb');
  const jsonEnd = isGlb ? 20 + bytes.readUInt32LE(12) : bytes.length;
  const gltf = JSON.parse(bytes.subarray(isGlb ? 20 : 0, jsonEnd));
  delete gltf.images;
  delete gltf.textures;
  delete gltf.samplers;
  if (gltf.materials) gltf.materials = gltf.materials.map((material) => ({
    name: material.name,
    alphaMode: material.alphaMode,
  }));
  if (!isGlb) {
    for (const buffer of gltf.buffers) {
      const data = await readFile(new URL(buffer.uri, url));
      buffer.uri = 'data:application/octet-stream;base64,' + data.toString('base64');
    }
    return loader.parseAsync(JSON.stringify(gltf), '');
  }
  const json = Buffer.from(JSON.stringify(gltf));
  const header = Buffer.concat([json, Buffer.alloc((4 - json.length % 4) % 4, 32)]);
  const binary = bytes.subarray(jsonEnd);
  const output = new Uint8Array(20 + header.length + binary.length);
  output.set(bytes.subarray(0, 20));
  new DataView(output.buffer).setUint32(8, output.length, true);
  new DataView(output.buffer).setUint32(12, header.length, true);
  output.set(header, 20);
  output.set(binary, 20 + header.length);
  return loader.parseAsync(output.buffer, '');
}

const server = await createServer({ server: { middlewareMode: true, ws: false }, optimizeDeps: { noDiscovery: true }, appType: 'custom' });
const dt = 1 / 60;
const groundMotion = { horizSpeed: 0, maxRunSpeed: 8.2, grounded: true, verticalVel: 0, inFocus: false,
  castTriggerAge: 10, aimPitch: 0, castAngleRad: 0 };

try {
  const { retargetMotion, findFootLinks } = await server.ssrLoadModule('/src/characterMotion.ts');
  const { SorcererCharacter } = await server.ssrLoadModule('/src/character.ts');
  const { FlightMotion } = await server.ssrLoadModule('/src/flight.ts');
  const { SuperSpeedMotion } = await server.ssrLoadModule('/src/superSpeed.ts');
  const { EarthBendingController } = await server.ssrLoadModule('/src/earthBending.ts');
  const { PlayerController } = await server.ssrLoadModule('/src/player.ts');
  const { PhysicsRegistry } = await server.ssrLoadModule('/src/physics.ts');
  const { BreakwaterDistrict } = await server.ssrLoadModule('/src/breakwaterDistrict.ts');
  const { DistrictBlockRendering } = await server.ssrLoadModule('/src/districtBlockRendering.ts');
  const { getTerrainHeight, TerrainSystem, waterAt } =
    await server.ssrLoadModule('/src/terrain.ts');
  const { districtModels } = await server.ssrLoadModule('/src/assetLoader.ts');
  const { NpcSystem } = await server.ssrLoadModule('/src/npcSystem.ts');
  const { ConsciousnessNetwork } = await server.ssrLoadModule('/src/shadowClones.ts');
  const { ActorRegistry } = await server.ssrLoadModule('/src/actorInteractions.ts');
  const { PhysicalCarrySystem } = await server.ssrLoadModule('/src/physicalCarry.ts');
  const { RelocationService } = await server.ssrLoadModule('/src/relocation.ts');
  const { SwapValidationService, makeEntityRef } = await server.ssrLoadModule('/src/swapValidation.ts');
  const { FireBendingController, FireGrid } = await server.ssrLoadModule('/src/fireBending.ts');
  const { WaterBendingController } = await server.ssrLoadModule('/src/waterBending.ts');
  const { PlayerSession, Factions, executeTechnique } = await server.ssrLoadModule('/src/combatRules.ts');
  const { ScenarioDirector } = await server.ssrLoadModule('/src/scenarios.ts');
  const { TimeManipulation } = await server.ssrLoadModule('/src/timeManipulation.ts');
  const { CONFIG, DEFAULT_EARTH_SETTINGS, DEFAULT_MATTER_SETTINGS, DEFAULT_PORTALS_SETTINGS, DEFAULT_SIZE_SETTINGS,
    DEFAULT_SWAP_SETTINGS, DEFAULT_TIME_SETTINGS, DEFAULT_WATER_SETTINGS } =
    await server.ssrLoadModule('/src/config.ts');
  const { SizeController } = await server.ssrLoadModule('/src/sizeManipulation.ts');
  const { MatterReconstruction } = await server.ssrLoadModule('/src/matterReconstruction.ts');
  const { fuseTouchingBodies, separateFusedBody } = await server.ssrLoadModule('/src/matterFusion.ts');
  const { createBoxPoly } = await server.ssrLoadModule('/src/slicer.ts');
  const { prepareVisualAssemblyFromObject } = await server.ssrLoadModule('/src/meshSlicer.ts');
  const { districtColliders, fitDistrictModel } = await server.ssrLoadModule('/src/districtProps.ts');
  const { MaterialStateRegistry } = await server.ssrLoadModule('/src/materialState.ts');
  const { ObjectPlacement } = await server.ssrLoadModule('/src/worldObjects.ts');
  const { PortalsController } = await server.ssrLoadModule('/src/portals.ts');
  const { createPortalFrame } = await server.ssrLoadModule('/src/portalMath.ts');
  assert.equal(CONFIG.world.size, 500);
  const motionLibraries = await Promise.all(['motion-1', 'motion-2'].map((id) => loadModel('characters/' + id + '.glb')));
  const rigs = await Promise.all(['operator', 'surveyor'].map(async (id) => {
    const source = await loadModel('characters/' + id + '.glb');
    return [id, { model: source.scene, animations: [...source.animations,
      ...motionLibraries.flatMap((library) => retargetMotion(library, source.scene))] }];
  }));

  for (const [id, assets] of rigs) {
    const character = new SorcererCharacter(assets);
    const links = findFootLinks(character.root);
    assert.equal(links.length, 2, id + ' has independent foot controls');
    const joint = (name) => character.root.getObjectByName(name).getWorldPosition(new THREE.Vector3());
    const flight = new FlightMotion();
    flight.active = true;
    flight.phase = 'hover';

    function play(name, motion, frames) {
      for (let i = 0; i < frames; i++) {
        character.update(dt, { ...groundMotion, ...motion });
        const hand = character.getCastHandWorldPosition();
        assert.ok(hand.toArray().every(Number.isFinite) && hand.length() < 2.5, id + ' ' + name + ' wrist transform');
      }
    }

    function expectLinkedFeet(name) {
      for (const { foot, shin, ankleInShin } of links) {
        const expected = shin.localToWorld(ankleInShin.clone());
        assert.ok(foot.getWorldPosition(new THREE.Vector3()).distanceTo(expected) < .015,
          id + ' ' + name + ' keeps the shoe attached to the shin');
      }
    }

    play('walk', { horizSpeed: 4.5 }, 40);
    play('sprint', { horizSpeed: 8.2 }, 45);
    const speed = new SuperSpeedMotion();
    for (const velocity of [14, 58]) {
      speed.horizSpeed = velocity;
      play('powered sprint', { superSpeed: speed, horizSpeed: velocity }, 23);
      const wrist = joint('WristL');
      play('powered sprint', { superSpeed: speed, horizSpeed: velocity }, 9);
      assert.ok(wrist.distanceTo(joint('WristL')) > .04, id + ' uses a moving sprint cycle at ' + velocity + ' m/s');
      expectLinkedFeet('powered sprint');
    }
    play('takeoff', { grounded: false, verticalVel: 4.5 }, 18);
    expectLinkedFeet('takeoff');
    play('fall', { grounded: false, verticalVel: -3.8 }, 25);
    expectLinkedFeet('fall');
    play('landing', {}, 10);
    expectLinkedFeet('landing');
    play('hover', { grounded: false, flight }, 60);
    expectLinkedFeet('hover');
    flight.phase = 'boost';
    flight.velocity.z = 43;
    play('boost', { grounded: false, flight }, 55);
    expectLinkedFeet('boost');
    flight.phase = 'brake';
    play('air brake', { grounded: false, flight }, 52);
    expectLinkedFeet('air brake');
    flight.active = false;
    play('return to idle', {}, 70);
    play('spectral ascent', { grounded: false, spectralDrift: true, verticalVel: 12 }, 45);
    const risingAnkle = joint('FootL');
    play('spectral descent', { grounded: false, spectralDrift: true, verticalVel: -12 }, 45);
    assert.ok(risingAnkle.distanceTo(joint('FootL')) > .07, id + ' shifts pose with spectral ascent and descent');
    expectLinkedFeet('spectral descent');
    play('carry', { carryWeight: 'heavy', horizSpeed: 3 }, 45);
    const left = joint('WristL');
    const right = joint('WristR');
    assert.ok(left.x > .06 && right.x < -.06 && Math.min(left.z, right.z) > .12, id + ' carry hands stay on their own sides');
    play('cast', { castTriggerAge: .08, aimPitch: .2 }, 12);
    const shoulders = joint('UpperArmL').sub(joint('UpperArmR')).normalize();
    assert.ok(shoulders.x > .58, id + ' keeps the cast follow-through oriented toward the target');
    play('focus', { inFocus: true }, 30);
    play('idle', {}, 30);
    const standingHead = joint('Head').y;
    play('dormant crouch', { dormant: true }, 30);
    assert.ok(joint('Head').y < standingHead - .12, id + ' uses a crouched pose during ground dormancy');
    for (const ability of ['telekinesis','fire','air','earth','water','portals','size','lightning','explosion','time','matter','limitless']) {
      play(ability, { elementalPose: { ability, action: 'aim', age: 1, holdBlend: .65 } }, 15);
    }
    character.dispose();
  }

  const assets = Object.fromEntries(await Promise.all(Object.entries(districtModels).map(async ([id, path]) =>
    [id, (await loadModel('district/' + path)).scene])));
  const scene = new THREE.Scene();
  const physics = new PhysicsRegistry(scene);
  await physics.init();

  const renderGroup = new THREE.Group();
  const batchRendering = new DistrictBlockRendering(renderGroup);
  const batchMembers = [2, 26].map((x) => ({
    currPos: new THREE.Vector3(x, 3, 2), currQuat: new THREE.Quaternion(), mesh: new THREE.Group(),
  }));
  for (const member of batchMembers) batchRendering.add(member, [2, 2, 2], 0xffffff);
  assert.equal(renderGroup.children.length, 1, 'nearby solid blocks share an instance batch');
  const blockMesh = renderGroup.children[0];
  assert.ok(blockMesh.boundingSphere.containsPoint(new THREE.Vector3(1, 2, 1)) &&
    blockMesh.boundingSphere.containsPoint(new THREE.Vector3(27, 4, 3)), 'the batch bounds retain both solids');
  batchMembers[1].releaseRenderInstance();
  batchRendering.prepareView();
  assert.ok(blockMesh.boundingSphere.radius < 2 && blockMesh.boundingSphere.center.equals(batchMembers[0].currPos),
    'mutation removes the destroyed member from the render bounds');
  batchMembers[0].releaseRenderInstance();
  assert.equal(blockMesh.visible, false, 'empty batches are skipped by rendering');
  // Flat working surface under the test yard and hall. The bridge check uses its authored collider.
  const ground = physics.addStaticBox(-18, 1.65, 0, 55, .55, 80);
  physics.tagTerrain(ground);
  const district = new BreakwaterDistrict(physics, assets);
  physics.tagTerrain(physics.addStaticBox(-122, 2.9, -47, 39, .5, 45));
  physics.tagTerrain(physics.addStaticBox(-117, 3.3, 53, 36, .5, 42));
  physics.tagTerrain(physics.addStaticBox(-5, 2.5, -114, 36.5, .5, 24.5));
  district.buildStatic(scene);
  district.spawnProps();
  physics.refreshSceneQueries();
  function checkRegistry() {
    const members = [...physics.entities.values()];
    const expected = members.filter((entity) => !entity.isFixed);
    assert.deepEqual([...physics.movableEntities].map(({ id }) => id), expected.map(({ id }) => id));
    assert.equal(physics.getDynamicBodyCount(), expected.length);
    assert.equal(physics.getActiveFragmentCount(), members.filter((entity) => entity.isFragment).length);
  }
  checkRegistry();
  const cameras = new THREE.PerspectiveCamera();
  const player = new PlayerController(cameras, physics, scene, rigs[0][1]);
  player.init();
  const originalColliders = physics.world.colliders.len();

  function tick(advance = player.stepNormalTick) {
    physics.step(dt, advance);
    player.update(dt, 0, 0, 1);
  }
  function place(x, z, y = getTerrainHeight(x, z)) {
    player.clearInput();
    player.yaw = 0;
    player.pitch = 0;
    player.teleportPose(new THREE.Vector3(x, y + player.getCapsuleDimensions().centerYFromFloor + .025, z),
      { supported: true, preserveMomentum: false, surfaceNormal: new THREE.Vector3(0, 1, 0) });
    physics.refreshSceneQueries();
  }

  place(16, -7);
  player.setKey('KeyW', true);
  for (let i = 0; i < 110; i++) tick();
  assert.ok(player.getCenterPos().z < -13.5, 'the walkable loading entrance admits the player');
  for (let i = 0; i < 240; i++) tick();
  assert.ok(player.getCenterPos().z > -25.56, 'the north hall wall stops the player');
  player.clearInput();
  player.setKey('Space', true);
  const hallFloor = player.getFeetPosition().y;
  let highest = hallFloor;
  for (let i = 0; i < 90; i++) {
    tick();
    highest = Math.max(highest, player.getFeetPosition().y);
  }
  assert.ok(highest - hallFloor > .85 && player.isGrounded(), 'a jump clears the hall floor and lands again');
  place(16, -24.95);
  player.yaw = Math.PI;
  tick();
  const aim = new THREE.Vector3();
  player.getCameraOriginAndDir(aim);
  assert.ok(aim.distanceTo(cameras.position) < .025, 'the close-wall shoulder camera and ability aim agree');
  place(-11, 32);
  player.toggleFlight();
  player.setKey('Space', true);
  for (let i = 0; i < 55; i++) tick(player.stepFlightMode);
  assert.ok(player.flight.active && player.getFeetPosition().y > 6, 'flight lifts the player clear of the ground');
  player.clearInput();
  player.setKey('KeyC', true);
  for (let i = 0; i < 200; i++) tick(player.stepFlightMode);
  assert.ok(!player.flight.active && player.isGrounded(), 'controlled flight descent touches down');

  place(-65, 73, 2.2);
  const sprintSettings = { ...player.superSpeed.settings, maxSprintSpeed: 85 };
  player.setSuperSpeedMode(true, sprintSettings);
  player.superSpeed.perception.toggle(sprintSettings);
  player.setKey('KeyW', true);
  player.setKey('ShiftLeft', true);
  for (let i = 0; i < 120; i++) physics.stepRealTime(dt, (realDt) => player.stepSuperSpeedMode(realDt));
  assert.ok(Math.abs(physics.timeScale - .03) < .001, 'perception still slows world physics');
  assert.ok(Math.abs(player.superSpeed.horizSpeed - sprintSettings.maxSprintSpeed) < .05,
    'perception sprint reaches the configured full speed');

  const heightOf = (x, z) => physics.world.castRay(
    new RAPIER.Ray({ x, y: 80, z }, { x: 0, y: -1, z: 0 }), 80, true,
    RAPIER.QueryFilterFlags.EXCLUDE_SENSORS
  );
  const bridge = heightOf(47.5, -35);
  assert.equal(physics.getEntityByCollider(bridge?.collider)?.label, 'Channel bridge deck');
  const mast = heightOf(-13.65 + 1.55 * .389, -26.7);
  assert.ok(mast && 80 - mast.timeOfImpact > 5.9, 'relocated streetlight has supporting collision outside the load tower');
  assert.ok(Math.abs(-26.7 - (-19)) > 3.2, 'streetlight is outside the tower footprint');
  for (const [expected, width, height] of [['Signal Park offices', 11.2, 15.6], ['Transit exchange', 12.4, 16.8],
    ['Harbor control', 9.8, 15.6], ['Pier Annex', 15.4, 7.1], ['Road maintenance depot', 13.4, 6.5],
    ['Parked sedan', 1.85, 1.5]]) {
    const entity = [...physics.entities.values()].find((candidate) => candidate.label === expected);
    assert.ok(entity, expected + ' has a gameplay assembly');
    const bounds = entity.assembly.max.clone().sub(entity.assembly.min);
    assert.ok(Math.abs(bounds.x - width) < .025 && Math.abs(bounds.y - height) < .025,
      expected + ' matches the authored dimensions in the gameplay mesh');
    if (expected === 'Parked sedan') {
      assert.equal(entity.colliders.length, 6, 'sedan has a chassis, cabin and four wheel colliders');
      assert.ok(entity.body.mass() > 25, 'vehicle mass is substantially greater than furniture');
    } else {
      const extents = entity.colliders[0].halfExtents();
      assert.ok(Math.abs(extents.x * 2 - bounds.x) < .025 && Math.abs(extents.y * 2 - bounds.y) < .025,
        expected + ' has a fitted collision volume');
    }
  }
  assert.equal(waterAt(-105, 165)?.id, 'mill-pond');
  assert.match(physics.getEntityByCollider(heightOf(47.5, -91)?.collider)?.label ?? '', /^Pilot Link bridge deck/);
  assert.ok(waterAt(86, -113)?.depth > 1 && getTerrainHeight(74, -103) > 2,
    'Pilot Pier projects over the basin and the station remains on dry ground');
  assert.match(physics.getEntityByCollider(heightOf(86, -113)?.collider)?.label ?? '', /^Pilot Pier bridge deck/);
  const byLabel = (label) => [...physics.entities.values()].find((entity) => entity.label === label);
  const catalog = new ObjectPlacement(scene, physics, { district: assets });
  const placementCamera = new THREE.PerspectiveCamera();
  placementCamera.position.set(-64, 5.4, 69);
  placementCamera.lookAt(-64, 2.2, 63);
  placementCamera.updateMatrixWorld();
  const looseBefore = physics.getDynamicBodyCount();
  catalog.begin({ key: 'hatchback', quantity: 3, scale: .5, drop: 0 });
  assert.equal(catalog.update(placementCamera, placementCamera.position, player.getCollider()), 'Click to spawn 3 objects');
  assert.ok(catalog.confirm());
  assert.equal(physics.getDynamicBodyCount(), looseBefore + 3, 'group placement creates three physical vehicles');
  const smallCars = [...physics.entities.values()].filter((p) => p.label === 'Hatchback' && p.currPos.x < -59 &&
    p.currPos.z > 55 && p.currPos.z < 74);
  assert.ok(smallCars.length === 3 && smallCars.every((car) => car.colliders.length === 6 && car.body.mass() < 4),
    'scaled sandbox vehicles keep compound colliders and mass appropriate for their size');
  assert.equal(catalog.clearNearby(new THREE.Vector3(-65, 3.4, 64), 14), 3);
  assert.ok(smallCars.every((car) => !physics.entities.has(car.id) && !physics.lineage.get(car.id)),
    'local sandbox cleanup removes placed objects and their repair lineage');
  assert.equal(physics.getDynamicBodyCount(), looseBefore, 'local cleanup preserves the district population of objects');
  const door = byLabel('Market Arcade door');
  assert.ok(door?.isFixed);
  const doorClosed = door.currPos.clone();
  assert.equal(district.expansion.doorAction(door), 'Door opened');
  assert.ok(door.currPos.z > doorClosed.z + .45);
  assert.equal(district.expansion.doorAction(door), 'Door closed');
  assert.ok(door.currPos.distanceTo(doorClosed) < .001);
  assert.equal(district.expansion.doorAction(door), 'Door opened');
  player.setSuperSpeedMode(false);
  physics.setTimeScale(1);
  place(doorClosed.x, -46, 3.4);
  player.setKey('KeyW', true);
  for (let i = 0; i < 100; i++) tick();
  assert.ok(player.getCenterPos().z < -49, 'the opened shop door admits the player');
  player.clearInput();
  place(-99.68, -48.35, 3.65);
  player.setKey('KeyW', true);
  let stairHeight = player.getFeetPosition().y;
  for (let i = 0; i < 175; i++) {
    tick();
    stairHeight = Math.max(stairHeight, player.getFeetPosition().y);
  }
  assert.ok(stairHeight > 6.6, 'the exterior stairs provide walkable upper-floor access ' + stairHeight);
  player.clearInput();

  const terraceEntry = byLabel('17 Larch Terrace door');
  const terraceBalcony = byLabel('17 Larch Terrace balcony slab');
  const terraceWindow = byLabel('17 Larch Terrace window frame');
  assert.ok(terraceEntry?.isFixed && terraceBalcony?.isFixed && terraceWindow?.colliders.length >= 4,
    'the Larch infill includes independent doors, window colliders and balconies');
  assert.ok(terraceWindow.assembly.components.some((part) => part.uvs?.length > 0));
  assert.equal(district.expansion.doorAction(terraceEntry), 'Door opened');
  place(terraceEntry.currPos.x, 45.2, 3.8);
  player.setKey('KeyW', true);
  for (let i = 0; i < 70; i++) tick();
  assert.ok(player.getCenterPos().z < 42.3, 'the Larch sidewalk and front stoop lead through the open door');
  player.clearInput();
  const balconyDoor = byLabel('17 Larch Terrace balcony door');
  assert.equal(district.expansion.doorAction(balconyDoor), 'Door opened');
  place(terraceBalcony.currPos.x + .1, balconyDoor.currPos.z - 1.05, terraceBalcony.currPos.y + .095);
  player.yaw = Math.PI;
  player.setKey('KeyW', true);
  for (let i = 0; i < 55; i++) tick();
  assert.ok(player.getCenterPos().z > 43.55 && player.isGrounded(), 'the balcony can be reached through its upper-floor door');
  player.clearInput();
  assert.equal(physics.getEntityByCollider(heightOf(terraceBalcony.currPos.x, terraceBalcony.currPos.z)?.collider)?.id,
    terraceBalcony.id, 'the balcony is a supporting collision surface');
  const fallenBalcony = physics.detachEntityToDynamic(terraceBalcony);
  const rails = [...physics.entities.values()].filter((entity) => entity.label === '17 Larch Terrace balcony rail');
  assert.ok(fallenBalcony.piece && fallenBalcony.collapsePositions.length === 3 && rails.length === 3 &&
    rails.every((rail) => !rail.isFixed), 'detaching the balcony releases all three physical rails');


  const pane = [...physics.entities.values()].find((entity) => entity.label === 'Market Arcade glass' && entity.currPos.z > -49);
  const facade = [...physics.entities.values()].find((entity) =>
    entity.label === 'Market Arcade window frame' && entity.currPos.z > -49 && entity.currPos.y < 7);
  const chair = byLabel('Market Arcade chair');
  assert.ok(pane && chair && chair.body.mass() < 8);
  assert.ok(facade?.colliders.length >= 4 && facade.assembly.components.some((piece) => piece.uvs?.length > 0),
    'the imported storefront retains its UVs and uses a compound frame around a separate pane');
  const target = pane.currPos.clone();
  chair.body.setTranslation(target.clone().add(new THREE.Vector3(0, -.09, 1.8)), true);
  chair.body.setLinvel({ x: 0, y: .1, z: -23 }, true);
  chair.body.enableCcd(true);
  physics.refreshSceneQueries();
  for (let i = 0; i < 17; i++) physics.step(dt);
  assert.ok(!physics.entities.has(pane.id), 'a fast physical chair breaks a fixed pane ' + JSON.stringify({
    target: target.toArray(), chair: chair.currPos.toArray(), velocity: chair.body.linvel(), mass: chair.body.mass(),
    impacts: physics.takeImpactCues().map((cue) => [cue.outcome, cue.position.toArray()]),
  }));
  assert.ok(physics.lineage.get(pane.id).colliderDescs.length, 'broken glass remains reconstructible');

  const deck = byLabel('Market Arcade floor slab');
  const post = byLabel('Market Arcade load column');
  const slashCamera = new THREE.PerspectiveCamera(55, 1.6, .1, 150);
  slashCamera.position.copy(post.currPos).add(new THREE.Vector3(0, 0, 3.4));
  slashCamera.lookAt(post.currPos);
  slashCamera.updateMatrixWorld();
  physics.queueTravelingSlash({
    worldNormal: new THREE.Vector3(0, 1, 0), worldOffset: post.currPos.y,
    camPos: slashCamera.position.clone(), camForward: new THREE.Vector3(0, 0, -1),
    castOrigin: slashCamera.position.clone(), slashDir: new THREE.Vector3(1, 0, 0),
    viewProjMatrix: slashCamera.projectionMatrix.clone().multiply(slashCamera.matrixWorldInverse),
    screenAx: 325, screenAy: 250, screenBx: 475, screenBy: 250, viewportW: 800, viewportH: 500,
    maxRange: 7.4, tolerancePx: 10, slashIndex: 0, delayMs: 0, travelSpeed: 64,
    castCounter: { newPieces: 0, budgetExceeded: false },
  });
  let fallen = 0;
  const damageTickStart = performance.now();
  for (let i = 0; i < 12; i++) {
    fallen += physics.advanceTravelingSlashes(dt).collapsePositions.length;
    physics.step(dt);
  }
  const damageSample = (performance.now() - damageTickStart) / 12;
  assert.ok(!physics.entities.has(post.id) && fallen > 2, 'Dismantle severs the load column and frees its linked structure');
  assert.ok(!physics.entities.has(deck.id), 'the original slab has yielded to rigid-body debris');
  const before = physics.entities.size;
  place(-153, 131);
  for (let i = 0; i < 35; i++) physics.step(dt);
  place(doorClosed.x, -46, 3.4);
  assert.ok(!physics.entities.has(deck.id) && physics.entities.size <= before + 18, 'travel preserves structural damage');
  checkRegistry();
  place(-119, -31, 3.4);
  const materials = new MaterialStateRegistry(physics);
  const matter = new MatterReconstruction(scene, physics, player, { dirtyTerrainCenters: () => [] },
    materials, {}, () => DEFAULT_MATTER_SETTINGS, () => {}, () => true);
  matter.pressArea(true);
  matter.releaseArea();
  for (let i = 0; i < 1080 && (matter.valleyWork || matter.batch); i++) {
    physics.step(dt, (step) => matter.step(step));
  }
  assert.ok(!matter.valleyWork && !matter.batch, 'combined world repair completes within 18 simulated seconds');
  const describeRepair = (prefix) => matter.reason + ' ' + [...physics.lineage.values()]
    .filter((r) => !r.alive && r.rootId === r.ref.id && r.label?.startsWith(prefix))
      .map((r) => {
        const plan = matter.plan(r);
        const blockingRoot = plan.blockingEntity && physics.lineage.getRootRecord(plan.blockingEntity.id);
        return `${r.label} (${r.supportNodeId})=${plan.reason}${blockingRoot ? ` (${blockingRoot.supportNodeId})` : ''}`;
      }).join('; ');
  assert.ok(physics.entities.get(post.id)?.isFixed && physics.entities.get(deck.id)?.isFixed,
    'Matter restores structural roots through its support-aware repair queue: ' + describeRepair('Market'));
  assert.ok(physics.entities.get(pane.id)?.isFixed && physics.lineage.collectLiveDescendants(pane.id).length === 0,
    'Matter reconstructs the pane and consumes its glass fragments');
  const restoredRails = [...physics.entities.values()].filter((entity) => entity.label === '17 Larch Terrace balcony rail');
  assert.ok(byLabel('17 Larch Terrace balcony slab')?.isFixed && restoredRails.length === 3 &&
    restoredRails.every((rail) => rail.isFixed),
    'the same world repair rebuilds the Larch balcony and support-linked rails: ' + describeRepair('17 Larch'));
  // A fallen wall plugs the deck's restore volume. The roof plugs the wall's
  // restore volume, and its missing beam must be staged with the other parts.
  const restoreRoots = ['deck', 'wall', 'beam', 'roof'].map((name, i) => {
    const id = 'linked-repair.' + name;
    const needs = [[], [['linked-repair.deck']], [['linked-repair.deck']], [['linked-repair.beam']]][i];
    physics.registerSupportNode(id, i === 0, needs);
    return district.part('Linked repair ' + name, [1.2, 1, 1.2], -69 + 3 * i, 7, 48,
      0x7c898d, 'concrete', true, id);
  });
  assert.ok(restoreRoots.every(Boolean));
  const supportFailure = physics.detachEntityToDynamic(restoreRoots[0]);
  assert.equal(supportFailure.collapsePositions.length, 3);
  for (const [i, x] of [[0, -66], [1, -69], [2, -60], [3, -66]]) {
    const [descendant] = physics.lineage.collectLiveDescendants(restoreRoots[i].id);
    const piece = physics.entities.get(descendant);
    assert.ok(piece?.body.isDynamic());
    piece.body.setRotation(new THREE.Quaternion(), false);
    piece.body.setTranslation({ x, y: 7, z: i === 0 || i === 2 ? 53 : 48 }, false);
  }
  physics.refreshSceneQueries();
  const deckRepair = matter.plan(physics.lineage.get(restoreRoots[0].id));
  assert.equal(deckRepair.blockingEntity?.label, 'Linked repair wall');
  matter.pressArea(true);
  matter.releaseArea();
  for (let i = 0; i < 120 && (matter.valleyWork || matter.batch); i++) matter.step(.05);
  assert.ok(restoreRoots.every(({ id }) => physics.entities.get(id)?.isFixed),
    'Matter restores the deck, its obstructing wall and roof, and the roof’s missing support together');
  materials.dispose();

  const npcSystem = new NpcSystem(scene, physics, { adventurer: rigs[0][1], mage: rigs[1][1] });
  npcSystem.spawnResidents();
  assert.ok(npcSystem.getSnapshot().total >= 8, 'residents populate multiple districts by default');
  const civilian = [...npcSystem.npcs.values()].find((entry) => entry.role === 'civilian');
  npcSystem.reactToHazard(civilian.pos.clone().add(new THREE.Vector3(1, 0, 0)), 5);
  assert.equal(civilian.behavior, 'flee', 'civilians react to nearby hazards');
  const actor = npcSystem.spawnNpc({ role: 'target', position: new THREE.Vector3(-116, 4.8, 54) });
  assert.ok(actor);
  physics.stepWorldSystems = (step) => npcSystem.update(step, player.getCenterPos(), false);
  const actorPos = actor.pos.clone();
  const history = npcSystem.capture();
  npcSystem.applyDirectHit(actor, new THREE.Vector3(11, 6, 0), 35);
  for (let i = 0; i < 30; i++) physics.step(dt);
  assert.ok(actor.physicsDriven && actor.pos.distanceTo(actorPos) > 2 && actor.hp < actor.maxHp,
    'the knockdown uses a rolling dynamic body with damage and momentum');
  npcSystem.setFrozen(actor, true);
  const frozenPos = { ...actor.body.translation() };
  for (let i = 0; i < 24; i++) physics.step(dt);
  assert.deepEqual({ ...actor.body.translation() }, frozenPos, 'selective Time freeze stops the dynamic actor');
  npcSystem.restore(history);
  assert.ok(actor.pos.distanceTo(actorPos) < .001 && actor.hp === actor.maxHp && !actor.frozen, 'rewind restores actor identity and health');
  const portals = new PortalsController(cameras, physics, player, {}, { playPortalCue() {}, playInterfaceCue() {} },
    { notifyCrossing() {}, notifyOpened() {}, notifyClosed() {}, hideEndpoint() {}, syncStraddlingProxies() {}, clear() {} },
    DEFAULT_PORTALS_SETTINGS, () => 0);
  const freeMount = { mode: 'free', hostKind: 'none' };
  portals.commitPortal('A', createPortalFrame(
    new THREE.Vector3(-62, 4.3, 58), new THREE.Quaternion(), 1.1, 1.6), freeMount);
  portals.commitPortal('B', createPortalFrame(
    new THREE.Vector3(-116, 5.98, 58), new THREE.Quaternion(), 1.1, 1.6), freeMount);
  const traverse = () => {
    const destination = new THREE.Vector3(-62, 4.3, 57.95);
    const velocity = new THREE.Vector3(0, 0, -11);
    const track = { rearmSlot: null, rearmExitSign: 1, lastD_A: 0, lastD_B: 0 };
    const crossed = portals.tryRelocateExternalActor(new THREE.Vector3(-62, 4.3, 58.37), destination, velocity,
      new THREE.Vector3(0, 0, -1), .34, track, { halfHeight: .56, collider: actor.collider });
    return { crossed, destination, velocity, track };
  };
  const exitBlocker = physics.addStaticBox(-116, 5.98, 58.66, .48, .55, .22);
  physics.refreshSceneQueries();
  assert.equal(traverse().crossed, false, 'the actor capsule cannot cross into an obstructed portal exit');
  physics.world.removeCollider(exitBlocker, false);
  physics.refreshSceneQueries();
  const crossing = traverse();
  assert.ok(crossing.crossed && crossing.destination.x < -115 && crossing.track.rearmSlot === 'B' &&
    Math.abs(crossing.velocity.length() - 11) < .01, 'linked portals carry a capsule across regions with momentum');
  portals.closePair();
  place(-63, 54, 2.2);
  const hostile = npcSystem.spawnNpc({ role: 'hostile', position: new THREE.Vector3(-63, 3.16, 50) });
  assert.ok(hostile);
  let strikes = 0;
  npcSystem.onPlayerStruck = () => { strikes++; };
  for (let i = 0; i < 130; i++) physics.step(dt);
  assert.ok(strikes > 0, 'a hostile closes distance and lands a close-range strike');
  npcSystem.dismissAll();

  place(-67, 58, 2.2);
  const network = new ConsciousnessNetwork(scene, physics, { adventurer: rigs[0][1], mage: rigs[1][1] });
  network.settings.cloneDurability = 1.75;
  const zero = new THREE.Vector3();
  const registry = physics.actors = new ActorRegistry(physics.world, npcSystem, network, () => ({
    id: network.activeCloneId, key: network.activeKey, kind: 'body', label: network.activeBodyLabel,
    pos: player.getCenterPos(), vel: player.getVelocity(), collider: player.getCollider(), scale: player.scale,
    hp: network.activeBodyHp, maxHp: network.activeBodyMaxHp, frozen: false,
  }), () => {});
  let canRestoreTerrain = true;
  let holdingForCheckpoint = false;
  const terrain = new TerrainSystem();
  const time = new TimeManipulation(scene, physics, player, { isHolding: () => holdingForCheckpoint }, {
    getTerrainEditRevision: () => 0, restoreTerrainToRevision: () => canRestoreTerrain,
    captureTerrainCheckpoint: () => ({ terrain: terrain.captureCheckpoint() }),
    restoreTerrainCheckpoint: (snapshot) => terrain.restoreCheckpoint(physics, snapshot.terrain),
    environment: { snapshotClock: () => ({}), restoreClock() {} },
  }, { exportSnapshot: () => ({ patches: [] }), restoreSnapshot() {} },
  { exportSnapshot: () => ({ cells: [] }), restoreSnapshot() {} },
  { exportSnapshot: () => [], restoreSnapshot() {} },
  () => DEFAULT_TIME_SETTINGS, () => {});
  time.actors = npcSystem;
  time.network = network;
  const session = new PlayerSession();
  time.session = session;
  physics.stepWorldSystems = (step) => network.update(step, player.getCenterPos(), player.getVelocity(), player.yaw, false);
  const originalKey = network.activeKey;
  const activeBody = () => ({ pos: player.getCenterPos(), vel: player.getVelocity(), yaw: player.yaw,
    scale: player.scale, archetype: 'adventurer', collider: player.getCollider(), grounded: player.isGrounded() });
  const applyTransfer = (result) => {
    assert.ok(result);
    player.setScale(result.newScale, 'center');
    player.teleportPose(result.newPos, { supported: result.grounded, surfaceNormal: new THREE.Vector3(0, 1, 0),
      preserveMomentum: false, overrideVelocity: result.newVel });
    player.setYawPitch(result.newYaw, 0);
    physics.refreshSceneQueries();
  };
  time.record(.12);
  assert.equal(network.manifest(player.getCenterPos(), 0, .8, 1, 'adventurer'), 1);
  const manifested = [...network.clones.values()][0];
  assert.equal(manifested.maxHp, 175);
  assert.equal(manifested.hp, 140);
  network.designateReserve(manifested.id);
  session.setPreset('combat');
  assert.equal(executeTechnique({ caster: session.id, body: network.activeKey, technique: 'dismantle' },
    { authorized: true, limited: true, clock: session.clock, pool: session.pool, stats: session.stats },
    () => true), 'executed');
  assert.ok(session.useStamina(network.activeKey, 25));
  assert.equal(session.pool.energy, 88);
  time.record(.12);
  assert.ok(network.requestInhabit(manifested.id));
  applyTransfer(network.commitPendingTransfer(activeBody()));
  const original = registry.get(originalKey);
  assert.equal(original.id, 0);
  assert.equal(original.maxHp, 100);
  assert.equal(session.pool.energy, 88, 'inhabiting a body preserves consciousness energy');
  assert.equal(session.staminaFor(network.activeKey), 100, 'stamina belongs to the individual body');
  assert.equal(session.staminaFor(originalKey), 75, 'the prior body retains its stamina');
  assert.equal(registry.fromCollider(original.collider), original);
  assert.equal(registry.raycast(original.pos.clone().add(new THREE.Vector3(0, 0, 2)), new THREE.Vector3(0, 0, -1), 5),
    original, 'a normal aim ray resolves the previous controlled body with ID zero');
  registry.hit(original, zero, 5);
  assert.equal(original.hp, 100, 'friendly fire is disabled by default');
  network.settings.friendlyFire = true;
  registry.hit(original, zero, 5);
  assert.equal(original.hp, 95);
  assert.ok(registry.steer(original, original.pos.clone().add(new THREE.Vector3(0, 2, 0)), dt));
  assert.ok(original.carried && original.body.isDynamic(), 'Telekinesis can physically steer the original body');
  registry.release(original, new THREE.Vector3(4, 0, 0));
  assert.equal(original.body.linvel().x, 4);
  registry.setFrozen(original, true);
  assert.ok(original.frozen && original.body.isFixed() && !registry.steer(original, original.pos, dt));
  time.record(.12);
  assert.ok(network.rejoin(0));
  time.record(.12);
  time.beginPreview();
  time.scrub(-.15);
  assert.ok(time.commitPreview());
  const restored = registry.get(originalKey);
  assert.ok(restored?.frozen && restored.body.isFixed() && restored.hp === 95);
  assert.equal(network.activeCloneId, manifested.id, 'rewind restores the controlled body and dismissed original');
  assert.equal(network.clones.size, 1);
  assert.notEqual(restored.collider.handle, original.collider.handle);
  registry.setFrozen(restored, false);
  registry.relocate(restored, restored.pos, zero);
  const ram = district.part('Impact fixture', [.65, .65, .65], restored.pos.x + 2, restored.pos.y,
    restored.pos.z + 1.03, 0xffffff, 'metal', false);
  assert.ok(ram);
  const launch = (offset) => {
    const start = restored.pos.clone().add(new THREE.Vector3(2, .02, offset));
    ram.body.setTranslation(start, true);
    ram.body.setLinvel({ x: -23, y: 0, z: 0 }, true);
    ram.body.setAngvel(zero, true);
    physics.refreshSceneQueries();
    for (let i = 0; i < 8; i++) physics.step(dt);
  };
  launch(1.03);
  assert.equal(restored.hp, 95, 'passing nearby does not count as a debris hit');
  launch(0);
  const hpAfterImpact = restored.hp;
  assert.ok(hpAfterImpact < 95, 'a real closing contact damages the actor');
  ram.body.setLinvel(zero, true);
  for (let i = 0; i < 8; i++) physics.step(dt);
  assert.equal(restored.hp, hpAfterImpact, 'a sustained contact does not apply damage every tick');
  physics.removeSliceable(ram);
  time.beginPreview();
  time.scrub(-10);
  assert.ok(time.commitPreview());
  assert.equal(network.activeKey, originalKey);
  assert.equal(network.clones.size, 0, 'rewind can branch before manifestation');
  assert.equal(network.manifest(player.getCenterPos(), 0, 1, 1, 'adventurer'), 1);
  const reserve = [...network.clones.values()][0];
  assert.ok(reserve.id > manifested.id, 'abandoned timeline identities are never reused');
  network.designateReserve(reserve.id);
  applyTransfer(network.onActiveBodyDefeated(activeBody()));
  assert.equal(network.activeKey, reserve.key);
  assert.equal(registry.get(originalKey)?.status, 'downed', 'reserve succession leaves a physical defeated body');
  network.reset();
  assert.equal(registry.get(originalKey), undefined, 'world reset invalidates previous body keys');
  time.reset(true);
  session.reset();
  session.setPreset('combat');
  const combat = new ActorRegistry(physics.world, npcSystem, network, () => ({
    id: network.activeCloneId, key: network.activeKey, kind: 'body', label: network.activeBodyLabel,
    pos: player.getCenterPos(), vel: player.getVelocity(), collider: player.getCollider(), scale: player.scale,
    hp: network.activeBodyHp, maxHp: network.activeBodyMaxHp, frozen: false, faction: 'player',
  }), () => {}, { rules: () => session.rules, factions: new Factions() });
  const scenario = new ScenarioDirector(npcSystem, session, () => session.refill(network.activeKey));
  time.scenarios = scenario;
  npcSystem.lethal = true;
  assert.ok(scenario.start('survival', { count: 1, difficulty: 1, energy: 50, health: 110,
    interval: 1, technique: 'dismantle' }, player.getCenterPos(), player.yaw));
  const firstWave = npcSystem.getById(scenario.current.enemies[0]);
  assert.ok(firstWave && time.saveCheckpoint(true));
  combat.hit(firstWave, zero, 500, undefined, { kind: 'cutting', faction: 'rival', attacker: 'npc:42' });
  assert.equal(firstWave.hp, 110, 'a rival cannot damage their own faction');
  combat.hit(firstWave, new THREE.Vector3(0, 3, 0), 500, undefined, { kind: 'cutting', faction: 'player', attacker: network.activeKey });
  assert.equal(firstWave.status, 'dead');
  assert.equal(firstWave.death.attacker, network.activeKey);
  assert.ok(firstWave.body.isDynamic());
  assert.equal(combat.healInRadius(firstWave.pos, .1), 1);
  assert.equal(npcSystem.getById(firstWave.id), firstWave, 'Matter revives the existing corpse');
  assert.equal(firstWave.hp, 110);
  assert.equal(firstWave.death, undefined);
  combat.hit(firstWave, zero, 500, undefined, { kind: 'cutting', faction: 'player', attacker: network.activeKey });
  scenario.update(.05, false);
  scenario.update(1.1, false);
  assert.equal(scenario.current.wave, 2, 'survival advances after the configured interval');
  assert.ok(!npcSystem.getById(firstWave.id));
  session.pool.energy = 11;
  holdingForCheckpoint = true;
  assert.equal(time.restoreCheckpoint(), false, 'restore rejects active physical carry');
  holdingForCheckpoint = false;
  assert.ok(time.restoreCheckpoint());
  assert.equal(session.pool.energy, 100, 'checkpoint restores consciousness resources');
  assert.equal(scenario.current.wave, 1);
  assert.equal(npcSystem.getById(firstWave.id)?.hp, 110, 'checkpoint restores the same actor identity and health');
  assert.equal(npcSystem.getSnapshot().total, 1, 'checkpoint removes actors from the abandoned scenario branch');
  scenario.abandon();
  assert.equal(npcSystem.getSnapshot().total, 0);
  time.reset(true);
  time.portals = portals;
  physics.setOnEntityRemoved(id => portals.handleEntityRemoved(id));
  physics.setPortalStepHooks(step => portals.stepBeforePhysics(step), step => portals.stepAfterPhysics(step));
  const host = district.part('Portal history wall', [10, 5, .4], -62, 7, 44, 0xffffff, 'concrete', true);
  const weight = district.part('Portal history weight', [.32, .32, .32], -64.2, 7, 45.55, 0xffffff, 'metal', false);
  assert.ok(host && weight);
  physics.refreshSceneQueries();
  const initialColliderCount = physics.world.colliders.len();
  time.record(.12);
  const hostCollider = host.colliders[0];
  const baseHooks = hostCollider.activeHooks();
  const mount = { mode: 'surface', hostKind: 'entity', hostCollider, hostEntityRef: physics.getEntityRef(host) };
  const frameA = createPortalFrame(new THREE.Vector3(-64.2, 7, 44.23), new THREE.Quaternion(), 1.1, 1.6);
  const frameB = createPortalFrame(new THREE.Vector3(-59.8, 7, 44.23), new THREE.Quaternion(), 1.1, 1.6);
  portals.commitPortal('A', frameA, mount);
  portals.commitPortal('B', frameB, mount);
  portals.closeEndpoint('A', true);
  assert.equal(hostCollider.activeHooks(), baseHooks | RAPIER.ActiveHooks.FILTER_CONTACT_PAIRS,
    'closing one aperture preserves its sibling’s contact filter on the same collider');
  assert.equal(physics.describeColliders(host)[0].activeHooks, baseHooks, 'saved collision geometry excludes temporary portal filters');
  portals.commitPortal('A', frameA, mount);
  const castWeight = () => {
    weight.body.setLinvel({ x: 0, y: 0, z: -14 }, true);
    for (let i = 0; i < 9 && weight.currPos.x < -61; i++) physics.step(dt);
    assert.ok(weight.currPos.x > -61 && weight.body.linvel().z > 10, 'a physical object crosses with outgoing momentum');
  };
  time.record(.12);
  castWeight();
  time.record(.12);
  physics.removeSliceable(host);
  assert.equal(portals.hasOpenPortals(), false, 'destroying the shared host closes both endpoints');
  time.record(.12);
  time.beginPreview();
  time.scrub(-.13);
  assert.ok(time.commitPreview());
  const rebuiltHost = physics.entities.get(host.id);
  assert.ok(rebuiltHost && rebuiltHost.colliders[0].handle !== hostCollider.handle && portals.hasLinkedPair());
  assert.equal(portals.portalA.hostColliderHandle, rebuiltHost.colliders[0].handle);
  assert.equal(portals.portalB.hostColliderHandle, rebuiltHost.colliders[0].handle);
  assert.equal(physics.world.colliders.len(), initialColliderCount + 8, 'rewind rebuilds each aperture sleeve once');
  assert.equal(portals.captureHistory().objects.find(([id]) => id === weight.id)?.[1].rearmWaitSlot, 'B');
  time.beginPreview();
  time.scrub(-.13);
  assert.ok(time.commitPreview());
  castWeight();
  time.beginPreview();
  time.scrub(-10);
  assert.ok(time.commitPreview());
  assert.equal(portals.hasOpenPortals(), false, 'rewind before placement removes both windows');
  assert.equal(physics.world.colliders.len(), initialColliderCount, 'rewind removes all temporary aperture colliders');
  assert.equal(rebuiltHost.colliders[0].activeHooks(), baseHooks);
  time.reset(true);
  physics.setPortalStepHooks(undefined, undefined);

  const size = new SizeController(cameras, physics, player, {}, { spawnPulse() {} }, { playSizeCue() {} }, DEFAULT_SIZE_SETTINGS);
  const resizedProp = district.part('Scale history target', [.77, .58, .61], -64, 10, 42, 0xffffff, 'wood', false);
  const sibling = district.part('Scale history sibling', [.77, .58, .61], -60, 10, 42, 0xffffff, 'wood', false);
  assert.ok(resizedProp && sibling);
  physics.refreshSceneQueries();
  const measure = (entity) => ({
    vertex: entity.assembly.components[0].positions[0],
    halfWidth: entity.colliders[0].shape.halfExtents.x,
    mass: entity.body.mass(),
  });
  const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < .0002, `${actual} should equal ${expected}`);
  const initialGeometry = measure(resizedProp);
  const siblingGeometry = measure(sibling);
  const targetHandle = resizedProp.body.handle;
  const geometryColliderCount = physics.world.colliders.len();
  time.record(.12);
  assert.ok(size.commitEntityScale(resizedProp, 1.4, 'grow', true));
  close(resizedProp.body.mass(), initialGeometry.mass * 1.4 ** 3);
  time.record(.12);
  assert.ok(size.commitEntityScale(resizedProp, 2, 'grow', true));
  assert.deepEqual(measure(sibling), siblingGeometry, 'scaling a prop cannot alter shared geometry on its sibling');
  time.record(.12);
  const largestGeometry = measure(resizedProp);
  canRestoreTerrain = false;
  time.beginPreview();
  time.scrub(-.13);
  assert.equal(time.commitPreview(), false);
  assert.deepEqual(measure(resizedProp), largestGeometry, 'failed rewind preserves live geometry and mass');
  assert.equal(physics.world.colliders.len(), geometryColliderCount, 'failed rewind releases its staged shape');
  canRestoreTerrain = true;
  time.beginPreview();
  time.scrub(-.13);
  assert.ok(time.commitPreview());
  assert.equal(resizedProp.body.handle, targetHandle, 'scale rewind keeps a live object’s rigid-body identity');
  assert.equal(resizedProp.scaleState.scale, 1.4);
  const rewoundGeometry = measure(resizedProp);
  close(rewoundGeometry.vertex, initialGeometry.vertex * 1.4);
  close(rewoundGeometry.halfWidth, initialGeometry.halfWidth * 1.4);
  close(rewoundGeometry.mass, initialGeometry.mass * 1.4 ** 3);
  assert.equal(physics.world.colliders.len(), geometryColliderCount);
  time.beginPreview();
  time.scrub(-10);
  assert.ok(time.commitPreview());
  assert.equal(resizedProp.scaleState, undefined);
  assert.deepEqual(measure(resizedProp), initialGeometry, 'rewind before resizing restores the original unscaled object');
  checkRegistry();
  time.reset(true);

  const cargoDoor = byLabel('North Freight Shed cargo door');
  const clerestory = byLabel('North Freight Shed window frame');
  assert.ok(cargoDoor?.isFixed && clerestory?.colliders.length >= 4 &&
    clerestory.assembly.components.some((part) => part.uvs?.length > 0),
    'the freight bay includes a cargo door and textured, independently glazed clerestories');
  const closed = cargoDoor.currPos.clone();
  const arrival = player.safeSpawn([closed.x, closed.z + 1.55]);
  assert.ok(arrival && Math.abs(arrival.x - closed.x) < .01 && Math.abs(arrival.z - closed.z - 1.55) < .01,
    'safe arrival uses the raised loading apron at the requested coordinates');
  const entrance = new THREE.Vector3(closed.x - 1.86, closed.y - .6, closed.z + 1.45);
  const direction = new THREE.Vector3(0, 0, -1);
  assert.equal(district.expansion.doorInReach(entrance, direction, entrance, player.getCollider())?.id, cargoDoor.id,
    'the cargo door can be selected at the edge of the loading bay');
  const blocker = physics.addStaticBox(closed.x + 3.5, closed.y, closed.z, .2, .8, .2);
  physics.refreshSceneQueries();
  assert.equal(district.expansion.doorAction(cargoDoor), 'Cargo door is blocked');
  assert.deepEqual(cargoDoor.currPos.toArray(), closed.toArray(), 'a blocked slide keeps the original collider pose');
  physics.world.removeCollider(blocker, true);
  physics.refreshSceneQueries();
  time.record(.12);
  const opening = district.expansion.doorAction(cargoDoor);
  if (opening !== 'Cargo door opened') {
    const col = cargoDoor.colliders[0];
    const contact = physics.world.castShape(col.translation(), col.rotation(), { x: 4.74, y: 0, z: 0 }, col.shape,
      .002, 1, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, col, cargoDoor.body);
    assert.fail(`The cargo path is blocked by ${physics.getEntityByCollider(contact?.collider)?.label ??
      JSON.stringify(contact?.collider.translation())}`);
  }
  assert.ok(cargoDoor.currPos.x > closed.x + 4.6);
  time.record(.12);
  time.beginPreview();
  time.scrub(-1);
  assert.ok(time.commitPreview());
  assert.ok(cargoDoor.currPos.distanceTo(closed) < .001, 'Time restores the closed cargo door and its collider');
  assert.equal(district.expansion.doorAction(cargoDoor), 'Cargo door opened');
  place(closed.x, closed.z + 1.5, 3.12);
  player.setKey('KeyW', true);
  for (let i = 0; i < 65; i++) tick();
  assert.ok(player.getCenterPos().z < closed.z - 1, 'the player can walk from the loading apron into the shed');
  player.clearInput();
  assert.equal(district.expansion.doorAction(cargoDoor), 'Cargo door closed');
  time.reset(true);

  const ball = byLabel('Basketball');
  const hoop = byLabel('Basketball rim');
  assert.ok(ball?.body.isDynamic() && Math.abs(ball.body.mass() - .6) < .001 &&
    ball.colliders[0].shape instanceof RAPIER.Ball, 'the court ball uses a bouncy spherical body');
  assert.ok(hoop?.isFixed && hoop.colliders.length === 13, 'the hoop has a physical rim and a board bracket');
  const ring = new THREE.Vector3();
  for (const segment of hoop.colliders.slice(0, 12)) ring.add(segment.translation());
  ring.divideScalar(12);
  const edge = physics.world.castRay(new RAPIER.Ray({ x: ring.x + .24, y: ring.y + .4, z: ring.z },
    { x: 0, y: -1, z: 0 }), .6, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS);
  assert.equal(physics.getEntityByCollider(edge?.collider)?.id, hoop.id, 'the hoop edge is physically solid');
  ball.body.setTranslation(ring.clone().add(new THREE.Vector3(0, .42, 0)), true);
  ball.body.setLinvel({ x: 0, y: -3, z: 0 }, true);
  physics.refreshSceneQueries();
  for (let i = 0; i < 12; i++) physics.step(dt);
  assert.ok(ball.currPos.y < ring.y - .16 && Math.hypot(ball.currPos.x - ring.x, ball.currPos.z - ring.z) < .02,
    'the ball can pass through the center of the hoop');
  let bounced = false;
  for (let i = 0; i < 64; i++) {
    physics.step(dt);
    if (ball.body.linvel().y > 1.1) bounced = true;
  }
  assert.ok(bounced, 'the ball rebounds from the collision-backed playing surface');

  const quay = byLabel('East Quay lookout deck');
  const quayPier = byLabel('East Quay lookout pier');
  assert.ok(quay?.isFixed && quayPier?.isFixed && waterAt(42.2, 13)?.depth > 1);
  place(34, 13, 2.44);
  player.yaw = -Math.PI / 2;
  player.setKey('KeyW', true);
  for (let i = 0; i < 110; i++) tick();
  assert.ok(player.getCenterPos().x > 39 && player.isGrounded(), 'the promenade leads onto the lookout over the channel');
  player.clearInput();
  const releasedQuay = physics.detachEntityToDynamic(quayPier);
  assert.equal(releasedQuay.collapsePositions.length, 9, 'losing a lookout pier releases the deck, guards and canopy');
  assert.ok(byLabel('East Quay lookout deck')?.body.isDynamic());
  assert.ok(byLabel('East Quay slatted canopy')?.body.isDynamic());

  const leg = byLabel('Freight gantry leg');
  const truss = byLabel('Freight gantry truss');
  assert.ok(leg?.colliders.length > 4 && truss?.colliders.length > 8, 'the gantry uses colliders for its steel members');
  const gantryCollapse = physics.detachEntityToDynamic(leg);
  assert.equal(gantryCollapse.collapsePositions.length, 3, 'losing a gantry leg releases the span and both hoist parts');
  assert.ok(!byLabel('Freight gantry truss')?.isFixed && !byLabel('Freight gantry trolley')?.isFixed);
  physics.actors = undefined;
  physics.stepWorldSystems = undefined;

  physics.clearAllSliceables();
  district.spawnProps();
  assert.ok(byLabel('Market Arcade glass')?.isFixed && byLabel('Market Arcade floor slab')?.isFixed,
    'world reset rebuilds glass, supports and the original slab');
  assert.ok(byLabel('17 Larch Terrace balcony slab')?.isFixed && byLabel('17 Larch Terrace balcony rail')?.isFixed,
    'world reset rebuilds the Larch balconies with their supports');
  assert.ok(byLabel('Freight gantry truss')?.isFixed && byLabel('North Freight Shed cargo door')?.isFixed,
    'world reset restores the freight gantry and its interactive cargo doors');
  assert.ok(byLabel('Basketball rim')?.isFixed && byLabel('Basketball')?.body.isDynamic() &&
    byLabel('East Quay lookout deck')?.isFixed, 'reset restores the ball, hoop and lookout support graph');
  assert.equal(physics.world.colliders.len(), originalColliders, 'reset releases actor, spawned and broken-body colliders');
  checkRegistry();

  // Simulate a grounded exchange with the exact two different capsule heights used in-game.
  {
    const cloneNetwork = new ConsciousnessNetwork(scene, physics, { adventurer: rigs[0][1] });
    place(-11, 38, 2.2);
    const from = player.getCenterPos();
    assert.equal(cloneNetwork.manifest(from, player.yaw, 1, 1, 'adventurer'), 1);
    const clone = [...cloneNetwork.clones.values()][0];
    cloneNetwork.relocateClone(clone.id, new THREE.Vector3(from.x - 3.5, 3.1, from.z), new THREE.Vector3());
    clone.grounded = true;
    const tryExchange = () => {
      assert.ok(cloneNetwork.requestExchange(clone.id));
      return cloneNetwork.commitPendingExchange(from, new THREE.Vector3(), 1, player.getColliderHandle(), true);
    };
    const blockedAt = new THREE.Vector3().copy(clone.pos);
    const blocker = physics.addStaticBox(blockedAt.x + .31, blockedAt.y + .3, blockedAt.z, .17, .7, .31);
    assert.equal(tryExchange(), null, 'ground alignment does not bypass a side wall');
    assert.ok(clone.pos.equals(blockedAt), 'blocked exchange leaves the inactive body in place');
    physics.world.removeCollider(blocker, false);
    const exchanged = tryExchange();
    assert.ok(exchanged?.grounded, 'both bodies exchange from the floor without jumping');
    assert.equal(exchanged.newActiveCenter.x, blockedAt.x);
    assert.ok(clone.pos.y - .9 >= 2.2, 'the taller clone receives a foot-aligned slot');
    player.teleportPose(exchanged.newActiveCenter, { supported: true, preserveMomentum: false,
      surfaceNormal: new THREE.Vector3(0, 1, 0) });
    assert.ok(cloneNetwork.requestInhabit(clone.id));
    const transferred = cloneNetwork.commitPendingTransfer(activeBody());
    assert.ok(transferred?.grounded, 'inhabit uses the controlled capsule dimensions on a grounded slot');
    assert.equal(cloneNetwork.activeCloneId, clone.id);
    assert.equal(cloneNetwork.clones.size, 1, 'the previous body remains in the network');
    cloneNetwork.reset();
  }

  const terrainPhysics = new PhysicsRegistry(new THREE.Scene());
  await terrainPhysics.init();
  {
    const basin = new TerrainSystem();
    const checkpoint = basin.captureCheckpoint();
    const cx = -37, cz = 20;
    const flatY = getTerrainHeight(cx, cz);
    terrainPhysics.tagTerrain(terrainPhysics.addStaticBox(cx, flatY - .35, cz, 18, .35, 24));
    terrainPhysics.refreshSceneQueries();
    const origin = new THREE.Vector3(cx, flatY + 4.8, cz + 11);
    const aimed = new THREE.Vector3(cx, flatY, cz + 3);
    const ghost = {
      getCameraOriginAndDir: (pos, dir) => { pos.copy(origin); dir.copy(aimed).sub(origin).normalize(); },
      getEyePosition: (out = new THREE.Vector3()) => out.copy(origin),
      getFeetPosition: () => origin.clone().setY(flatY + .065),
      getCapsuleDimensions: () => ({ radius: CONFIG.player.capsuleRadius }),
      getCollider: () => undefined, getBody: () => undefined,
    };
    const earth = new EarthBendingController(terrainPhysics, { editTerrain: (args) => basin.applyTerrainEdit(terrainPhysics, args) },
      ghost, {}, { playEarthCast() {}, playInterfaceCue() {} }, () => ({ spawnGritBurst() {}, spawnCrackRing() {} }));
    earth.configure({ ...DEFAULT_EARTH_SETTINGS });
    const stepBuild = () => { for (let i = 0; i < 20; i++) earth.stepFixed(dt); };
    const tracked = (label) => [...terrainPhysics.entities.values()].filter((entity) => entity.label === label);
    earth.onKeyDownQ(0, false);
    earth.onMouseDown(2, false);
    stepBuild();
    const firstStatus = earth.getHudSnapshot().reticleLabel;
    aimed.z -= 4;
    stepBuild();
    const secondStatus = earth.getHudSnapshot().reticleLabel;
    aimed.z -= 4;
    stepBuild();
    const thirdStatus = earth.getHudSnapshot().reticleLabel;
    earth.onMouseUp(2, true);
    const path = tracked('Earth path segment');
    assert.ok(path.length >= 3, `holding RMB draws more than one real path segment (${path.length} at ${cx},${cz}; ${firstStatus} / ${secondStatus} / ${thirdStatus})`);
    assert.ok(path.every((entity) => terrainPhysics.lineage.get(entity.id).terrainSource && entity.colliders.length));
    assert.ok(path[0].currPos.y + path[0].assembly.max.y >= flatY + .28, 'the deck sits above ground with only its base bedded in');
    const base = path[1];
    earth.configure({ ...DEFAULT_EARTH_SETTINGS, constructionWidth: 1.2 });
    origin.set(base.currPos.x - 5, base.currPos.y + 4, base.currPos.z);
    aimed.copy(base.currPos).add(new THREE.Vector3(0, .145, 0));
    earth.onMouseDown(2, false);
    stepBuild();
    const stackedStatus = earth.getHudSnapshot().reticleLabel;
    earth.onMouseUp(2, true);
    const elevated = tracked('Earth path segment').at(-1);
    assert.ok(elevated.id !== path.at(-1).id, `a new stroke can start on top of a finished path (${stackedStatus})`);
    assert.ok(elevated.currPos.y > base.currPos.y + .28, 'the stacked stroke sits above its support');
    assert.deepEqual(terrainPhysics.getSupportNode(elevated.supportNodeId).supportSets, [[base.supportNodeId]]);
    earth.configure({ ...DEFAULT_EARTH_SETTINGS });
    earth.onKeyDownX(false);
    origin.set(cx + 7, flatY + 4.8, cz + 11);
    aimed.set(cx + 7, flatY, cz + 4);
    earth.onMouseDown(2, false);
    stepBuild();
    earth.onMouseUp(2, true);
    const ramp = tracked('Earth ramp segment').at(-1);
    assert.ok(ramp && ramp.assembly.max.y - ramp.assembly.min.y > DEFAULT_EARTH_SETTINGS.constructionThickness + .4,
      'the ramp has sloped collision geometry');
    earth.onKeyDownX(false);
    origin.set(cx - 8, flatY + 4.8, cz + 10);
    aimed.set(cx - 8, flatY, cz + 4);
    earth.onMouseDown(2, false);
    stepBuild();
    earth.onMouseUp(2, true);
    assert.ok(tracked('Earth wall segment').length === 1, 'a drawn wall has a registered collider');
    assert.ok(terrainPhysics.detachEntityToDynamic(base).collapsePositions.length,
      'detaching the lower earth support makes the stacked stroke collapse');
    assert.ok(!terrainPhysics.entities.has(elevated.id), 'the supported path no longer has a fixed body');
    const earthMaterials = new MaterialStateRegistry(terrainPhysics);
    const repair = new MatterReconstruction(new THREE.Scene(), terrainPhysics, ghost,
      { editTerrain: (args) => basin.applyTerrainEdit(terrainPhysics, args) }, earthMaterials, {},
      () => DEFAULT_MATTER_SETTINGS, () => {}, () => true);
    for (const original of [base, elevated]) {
      const root = terrainPhysics.lineage.get(original.id);
      const plan = repair.plan(root);
      assert.equal(plan.reason, undefined, 'source-backed Earth can be reconstructed in its seated position');
      assert.equal(repair.commit(plan), undefined);
      assert.ok(terrainPhysics.entities.get(original.id)?.isFixed, 'repair restores the original fixed identity');
    }

    earth.onKeyDownX(false);
    const crossZ = (path[0].currPos.z + base.currPos.z) * .5;
    origin.set(cx - 7, flatY + 4.8, crossZ);
    aimed.set(cx - 2.8, flatY, crossZ);
    earth.onMouseDown(2, false);
    stepBuild();
    aimed.x = cx + 1;
    stepBuild();
    stepBuild();
    const joined = tracked('Earth path segment').find((entity) => entity.id > elevated.id &&
      terrainPhysics.lineage.get(entity.id)?.earthStroke?.seamIds?.includes(path[0].id));
    assert.ok(joined, `a crossing stroke joins old stone (${earth.getHudSnapshot().reticleLabel})`);
    earth.onMouseUp(2, true);
    const joinedRoot = terrainPhysics.lineage.get(joined.id);
    assert.ok(joinedRoot.earthStroke.seamIds.includes(base.id), 'one crossing can join more than one older segment');
    assert.ok(joinedRoot.earthStroke.end.y > terrainPhysics.lineage.get(base.id).earthStroke.end.y + .25,
      'the crossing climbs onto the older path while the stone meets at the seam');
    terrainPhysics.detachEntityToDynamic(joined);
    assert.equal(repair.plan(joinedRoot).reason, undefined, 'Matter honors the crossing seams during reconstruction');
    aimed.x = cx - 2.1;
    const candidate = earth.sampleBuildPiece();
    assert.ok(candidate && !candidate.error);
    const obstacle = terrainPhysics.spawnSliceable(createBoxPoly(.8, .8, .8, 0), 'metal', candidate.pos,
      new THREE.Quaternion(), undefined, undefined, false, false, undefined, 'Test clearance crate');
    terrainPhysics.refreshSceneQueries();
    assert.ok(obstacle && !earth.construct(candidate), 'a movable body still blocks the same construction');
    earthMaterials.dispose();
    basin.restoreCheckpoint(terrainPhysics, checkpoint);
    terrainPhysics.clearAllSliceables();
  }
  {
    const physicalScene = terrainPhysics.scene;
    const camera = new THREE.PerspectiveCamera(62, 1, .05, 500);
    const pilot = new PlayerController(camera, terrainPhysics, physicalScene, rigs[0][1]);
    pilot.init();
    pilot.setViewMode('first');
    const up = new THREE.Vector3(0, 1, 0);
    const x = -37, z = 29;
    const floor = getTerrainHeight(x, z);
    const warp = (px, pz) => {
      pilot.setYawPitch(0, 0);
      pilot.teleportPose(new THREE.Vector3(px, floor + pilot.getCapsuleDimensions().centerYFromFloor + .024, pz),
        { supported: true, preserveMomentum: false, surfaceNormal: up });
      terrainPhysics.refreshSceneQueries();
      pilot.syncCamera(0, 0, 1, 0);
    };
    const prop = (dims, center, fixed = false) => terrainPhysics.spawnSliceable(createBoxPoly(...dims, 0),
      'wood', new THREE.Vector3(...center), new THREE.Quaternion(), undefined, undefined, false, fixed);

    warp(x, z + 4);
    const wall = prop([4.5, 2.9, .23], [x, floor + 1.42, z], true);
    terrainPhysics.refreshSceneQueries();
    pilot.toggleFlight();
    pilot.flight.velocity.set(0, 0, -53);
    for (let frame = 0; frame < 18; frame++) terrainPhysics.step(dt, pilot.stepFlightMode);
    assert.ok(!terrainPhysics.entities.has(wall.id), 'boost flight opens a real hole in a fixed timber wall');
    assert.ok(pilot.getCenterPos().z < z - 1, 'remaining flight momentum takes the player through the hole');
    if (pilot.flight.active) pilot.toggleFlight();
    terrainPhysics.clearAllSliceables();

    warp(x, z + 4);
    const carry = new PhysicalCarrySystem(terrainPhysics, physicalScene);
    const blink = new RelocationService(terrainPhysics, pilot, carry);
    const options = () => ({
      mode: 'air', aimOrigin: pilot.getEyePosition(), aimDir: new THREE.Vector3(0, 0, -1), airDistance: 13,
      maxRange: 35, ledgeAssist: true, carryEnabled: true, epoch: 1,
    });
    const handProp = prop([.6, .6, .6], [x, floor + 1.47, z + 2.25]);
    terrainPhysics.refreshSceneQueries();
    carry.step(dt, pilot.getCenterPos(), pilot.getFeetPosition().y, pilot.getCollider(), pilot.getBody(),
      0, 0, 'first', pilot.getEyePosition(), new THREE.Vector3(0, 0, -1), pilot.orbitDist, false);
    assert.ok(carry.tryGrab(pilot.getCenterPos(), pilot.getFeetPosition().y, pilot.getCollider(), pilot.getBody(), 0, 0, 'first'));
    const heldBefore = new THREE.Vector3().copy(handProp.body.translation());
    const holdingIntent = options();
    const heldDest = blink.resolve(holdingIntent);
    assert.ok(heldDest.ok && blink.commit(heldDest.destination, holdingIntent, { preserveMomentum: false }).ok,
      'held-object blink commits through the normal carry service');
    assert.ok(new THREE.Vector3().copy(handProp.body.translation()).distanceTo(heldBefore) > 6);
    carry.reset();
    terrainPhysics.removeSliceable(handProp);

    warp(x, z + 4);
    const localNpcs = new NpcSystem(physicalScene, terrainPhysics, { adventurer: rigs[0][1] });
    const localClones = new ConsciousnessNetwork(physicalScene, terrainPhysics, { adventurer: rigs[0][1] });
    const actors = new ActorRegistry(terrainPhysics.world, localNpcs, localClones, () => ({ key: localClones.activeKey,
      id: localClones.activeCloneId, kind: 'body', label: 'Pilot', pos: pilot.getCenterPos(), vel: pilot.getVelocity(),
      collider: pilot.getCollider(), scale: 1, frozen: false, hp: 100, maxHp: 100 }), () => {});
    terrainPhysics.actors = actors;
    const npc = localNpcs.spawnNpc({ role: 'target', position: new THREE.Vector3(x + 2, floor + .92, z + 3) });
    assert.ok(npc);
    const npcOrigin = npc.pos.clone(), pilotOrigin = pilot.getCenterPos();
    const withContact = (passenger) => ({ ...options(), contact: {
      passenger, maxMass: 3000, maxDimension: 12, permitsActor: (actor) => actors.permitsContactBlink(actor, 'player', true),
    } });
    const npcIntent = withContact({ key: npc.key, label: npc.label });
    terrainPhysics.refreshSceneQueries();
    const npcDest = blink.resolve(npcIntent);
    assert.ok(npcDest.ok, npcDest.label);
    assert.ok(blink.commit(npcDest.destination, npcIntent, { preserveMomentum: false }).ok);
    assert.ok(npc.pos.clone().sub(pilot.getCenterPos()).distanceTo(npcOrigin.sub(pilotOrigin)) < .03,
      'NPC passenger retains the relative pose and identity');
    localNpcs.removeNpc(npc.id);

    warp(x, z + 4);
    const model = fitDistrictModel(assets, 'van', [2.2, 2.3, 4.6]);
    const bodyPose = new THREE.Vector3(x + 2.5, floor + 1.16, z + 3.2);
    const van = terrainPhysics.spawnVisualSliceable(prepareVisualAssemblyFromObject(model, 'metal').assembly, 'metal',
      bodyPose, new THREE.Quaternion(), undefined, undefined, false, false, undefined,
      districtColliders([2.2, 2.3, 4.6], 'metal', 'van'), 'Test passenger van');
    assert.ok(van.colliders.length > 4);
    const intent = withContact({ ref: terrainPhysics.getEntityRef(van), label: van.label });
    const vanStart = new THREE.Vector3().copy(van.body.translation());
    const start = pilot.getCenterPos();
    terrainPhysics.refreshSceneQueries();
    const vanDestination = blink.resolve(intent);
    assert.ok(vanDestination.ok, vanDestination.label);
    const obstructed = vanStart.clone().sub(start).add(vanDestination.destination.center);
    const block = terrainPhysics.addStaticBox(obstructed.x, obstructed.y + .2, obstructed.z, .48, .95, .48);
    assert.equal(blink.commit(vanDestination.destination, intent, { preserveMomentum: false }).ok, false);
    assert.ok(pilot.getCenterPos().equals(start) && new THREE.Vector3().copy(van.body.translation()).equals(vanStart),
      'blocked compound passenger rejects the entire blink');
    terrainPhysics.world.removeCollider(block, false);
    const handles = van.colliders.map(collider => collider.handle);
    assert.ok(blink.commit(vanDestination.destination, intent, { preserveMomentum: false }).ok, 'the same large compound fits once clear');
    assert.deepEqual(van.colliders.map(collider => collider.handle), handles, 'every vehicle collider moves with the same body');
    warp(x, z + 4);
    van.body.setTranslation(bodyPose, true);
    terrainPhysics.refreshSceneQueries();
    const swap = new SwapValidationService(terrainPhysics, pilot, carry, blink);
    const plannedSwap = swap.planSelfSwap(makeEntityRef(van, terrainPhysics.worldGeneration), DEFAULT_SWAP_SETTINGS);
    assert.ok(plannedSwap.ok, plannedSwap.label);
    assert.ok(swap.commitPlan(plannedSwap.plan, DEFAULT_SWAP_SETTINGS).ok, 'Position Swap accepts a clear compound vehicle');
    assert.ok(pilot.isGrounded() && Math.abs(pilot.getVelocity().y) < .01, 'a supported swap does not force a jump');
    assert.deepEqual(van.colliders.map(collider => collider.handle), handles);
    terrainPhysics.removeSliceable(van);

    warp(x, z + 4);
    const localTime = new TimeManipulation(physicalScene, terrainPhysics, pilot, carry, {
      getTerrainEditRevision: () => 0, environment: { snapshotClock: () => ({}) },
    }, { exportSnapshot: () => ({ patches: [] }) }, { exportSnapshot: () => ({ cells: [] }) },
    { exportSnapshot: () => [] }, () => DEFAULT_TIME_SETTINGS, () => {});
    localTime.network = localClones;
    localTime.session = new PlayerSession();
    const originalKey = localClones.activeKey;
    const historical = pilot.getCenterPos();
    for (let i = 0; i < 18; i++) localTime.record(.12);
    warp(x, z + 7);
    for (let i = 0; i < 6; i++) localTime.record(.12);
    assert.ok(localTime.rewindPersonal(), localTime.message);
    assert.ok(pilot.getCenterPos().distanceTo(historical) < .06 && localClones.activeKey === originalKey,
      'Personal Rewind restores the recent pose while preserving the controlled body identity');
    terrainPhysics.actors = undefined;
    terrainPhysics.clearAllSliceables();

    warp(x, z + 4);
    const materials = new MaterialStateRegistry(terrainPhysics);
    const fireGrid = new FireGrid();
    const silent = new Proxy({}, { get: () => () => {} });
    const fire = new FireBendingController(terrainPhysics, pilot, materials, fireGrid, {}, silent, () => silent);
    const board = prop([1.1, 1.4, .55], [x, floor + 1.18, z + .3], true);
    terrainPhysics.refreshSceneQueries();
    fire.onMouseDown(0, false, true);
    for (let i = 0; i < 82; i++) fire.stepFixed(dt, dt);
    fire.onMouseUp(0, true);
    assert.ok(materials.getState(board.id)?.heat > .45, 'Fire Whip transfers heat to a solid target');
    terrainPhysics.removeSliceable(board);
    const lifted = prop([.72, .72, .72], [x, floor + 1.4, z - .85]);
    terrainPhysics.refreshSceneQueries();
    const water = new WaterBendingController(terrainPhysics, pilot, silent, silent,
      { recordSandboxCreate() {}, addVolume() {}, sampleSourceInRadius: () => null, getTotalPooledVolume: () => 0 },
      fireGrid, materials, { ...DEFAULT_WATER_SETTINGS }, () => {});
    water.setActive(true);
    water.addReserveVolume(2);
    water.onMouseDown(0, true);
    for (let i = 0; i < 32; i++) water.step(dt, dt);
    assert.ok(materials.getState(lifted.id)?.moisture > .1, 'Water Arms wets the held body');
    assert.ok(water.getSnapshot().heldVolume < 2 && Math.abs(lifted.body.linvel().y) > 1, 'Water Arms consumes reserve and moves the target');
    water.onMouseUp(0);
    materials.dispose();
    pilot.character.dispose();
    terrainPhysics.clearAllSliceables();
  }
  {
    const wood = (x) => terrainPhysics.spawnSliceable(createBoxPoly(1, 1, 1, 0), 'wood',
      new THREE.Vector3(x, 9, 0), new THREE.Quaternion());
    const first = wood(-.51), second = wood(.51);
    terrainPhysics.refreshSceneQueries();
    const mass = first.body.mass() + second.body.mass();
    const fused = fuseTouchingBodies(terrainPhysics, first, second).entity;
    assert.ok(fused && fused.colliders.length === 2, 'fusion creates one compound body with both hulls');
    assert.ok(Math.abs(fused.body.mass() - mass) < .01 && terrainPhysics.entities.size === 1);
    assert.equal(terrainPhysics.lineage.get(first.id).fusionOwner, fused.id);
    assert.equal(terrainPhysics.lineage.get(second.id).fusionOwner, fused.id);
    const split = separateFusedBody(terrainPhysics, fused).entities;
    assert.deepEqual(split.map((entity) => entity.id), [first.id, second.id]);
    assert.ok(Math.abs(split.reduce((sum, entity) => sum + entity.body.mass(), 0) - mass) < .01);
    assert.equal(terrainPhysics.entities.size, 2, 'separation preserves exactly the two original physical identities');
    assert.equal(terrainPhysics.lineage.get(fused.id).fusionMembers, undefined);
    terrainPhysics.clearAllSliceables();
  }
  const edit = { x: 89, z: 109, radius: 2, deltaY: .3, protectBuildings: false };
  const unedited = terrain.captureCheckpoint();
  assert.ok(terrain.applyTerrainEdit(terrainPhysics, edit).ok);
  const savedGround = terrain.captureCheckpoint();
  const savedHeight = getTerrainHeight(edit.x, edit.z);
  for (let index = 0; index < 513; index++) {
    assert.ok(terrain.applyTerrainEdit(terrainPhysics, { ...edit, deltaY: index % 2 ? .12 : -.12 }).ok);
  }
  assert.equal(terrain.restoreToRevision(terrainPhysics, savedGround.revision), false, 'short terrain history expired');
  assert.notEqual(getTerrainHeight(edit.x, edit.z), savedHeight);
  terrain.restoreCheckpoint(terrainPhysics, savedGround);
  assert.equal(getTerrainHeight(edit.x, edit.z), savedHeight, 'the checkpoint restores terrain after the edit journal expires');
  terrain.restoreCheckpoint(terrainPhysics, unedited);
  terrainPhysics.world.free();
  const tickTimes = [];
  for (let i = 0; i < 180; i++) {
    const benchmark = performance.now();
    physics.step(dt);
    tickTimes.push(performance.now() - benchmark);
  }
  tickTimes.sort((a, b) => a - b);
  console.log(`Populated-region fixture: ${physics.entities.size} sliceables, ${physics.getDynamicBodyCount()} movable; ` +
    `180 Rapier/registry ticks median ${tickTimes[89].toFixed(2)} ms, p95 ${tickTimes[170].toFixed(2)} ms; ` +
    `12 slicing/collapse ticks averaged ${damageSample.toFixed(2)} ms (headless CPU, no terrain mesh or rendering).`);
  player.character.dispose();
  physics.world.free();
  console.log('Passed Breakwater traversal, structures and repair, actor physics, clone succession, factions, death and revival, Survival, checkpoints, portal and Size rewind, and reset.');
} catch (error) {
  console.error(error.stack ?? error);
  process.exitCode = 1;
} finally {
  await server.close();
}
